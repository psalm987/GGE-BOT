import { useState } from "react"
import { Icon } from "@gge/ui"
import type { ItemArt } from "./item-art.ts"

/**
 * A package's picture with its pack size. The game's own picture sits on a plain tile, as it carries the game's own
 * look; the glyph that stands in when there is none, or it fails to load, sits on a frame of its price tier.
 */
export function StoreItemArt({ art, amount, size = 72, language }: { art: ItemArt; amount: number; size?: number; language: string }) {
    const [failed, setFailed] = useState<string>()
    const picture = art.picture !== undefined && art.picture !== failed ? art.picture : undefined
    const look = picture ? "gge-store-art gge-store-art-picture" : `gge-store-art gge-store-art-${art.frame}`
    const inner = Math.round(size * (picture ? 0.84 : 0.62))
    return (
        <span className={look} style={{ "--gge-tint-of": `var(--gge-${art.tint})`, width: size, height: size } as React.CSSProperties}>
            {picture
                ? <img src={picture} alt="" width={inner} height={inner} loading="lazy" decoding="async" onError={() => setFailed(picture)} />
                : <Icon icon={art.icon} size={inner} />}
            <span className="gge-store-art-amount">{`${new Intl.NumberFormat(language).format(amount)}×`}</span>
        </span>
    )
}
