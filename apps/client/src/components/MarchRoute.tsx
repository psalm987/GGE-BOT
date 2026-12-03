import { useTranslation } from "react-i18next"
import type { MarchPlace } from "@gge/contracts"

const place = (at: MarchPlace) => at.name ? `${at.name} (${at.x}:${at.y})` : `${at.x}:${at.y}`

/** A march's start and end, with an arrow that points the way the page reads. */
export function MarchRoute({ from, to, className }: { from: MarchPlace; to: MarchPlace; className?: string }) {
    const { i18n } = useTranslation()
    return (
        <span className={className}><bdi>{place(from)}</bdi> <span aria-hidden>{i18n.dir(i18n.language) === "rtl" ? "←" : "→"}</span> <bdi>{place(to)}</bdi></span>
    )
}
