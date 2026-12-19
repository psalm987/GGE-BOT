import { useState } from "react"
import { Icon } from "@gge/ui"
import type { CurrencyLook } from "./store-art.ts"

/** A currency's picture from the game, or its glyph when the app has none or it fails to load. */
export function CurrencyPicture({ look, size }: { look: CurrencyLook; size: number }) {
    const [failed, setFailed] = useState<string>()
    if (!look.picture || failed === look.picture) return <Icon icon={look.icon} size={size} />
    const src = look.picture
    return <img src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setFailed(src)} />
}
