import { useTranslation } from "react-i18next"
import type { MarchPlace } from "@gge/contracts"
import { placeName } from "../map-art.ts"

/** A march's start and end, with an arrow that points the way the page reads. */
export function MarchRoute({ from, to, kingdom, className }: { from: MarchPlace; to: MarchPlace; kingdom: number; className?: string }) {
    const { t, i18n } = useTranslation("client")
    const place = (at: MarchPlace) => {
        const name = placeName(at, kingdom, key => t(key))
        return name ? `${name} (${at.x}:${at.y})` : `${at.x}:${at.y}`
    }
    return (
        <span className={className}><bdi>{place(from)}</bdi> <span aria-hidden>{i18n.dir(i18n.language) === "rtl" ? "←" : "→"}</span> <bdi>{place(to)}</bdi></span>
    )
}
