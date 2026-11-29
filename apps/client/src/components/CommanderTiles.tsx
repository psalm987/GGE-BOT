import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { MAX_COMMANDERS } from "@gge/contracts"
import "./commanders.css"

/** The commanders the bot last counted on the account, never above the game's limit. */
export function useRoster(commanders: number | null) {
    const { t } = useTranslation("client")
    if (commanders === null)
        return t("plugins.commanders.unknown")
    const count = Math.min(commanders, MAX_COMMANDERS)
    return count === 0 ? t("plugins.commanders.none") : count === 1 ? t("plugins.commanders.one") : t("plugins.commanders.owned", { count })
}

/** One tile as the caller wants it drawn. `order` is the send order badge, `owned` marks a commander that has an owner without being the picked one. */
export type TileView = { position: number; label: string; pressed: boolean; beyond: boolean; order?: number | null; owned?: boolean }

/**
 * The tile grid, the line under it and the roster line, shared by the module's commander picker and the account's
 * commander map. `extra` holds tiles after the 50. `status` is the line about what is picked.
 */
export function CommanderTiles({ tiles, groupLabel, commanders, disabled, onPick, extra, status }: {
    tiles: TileView[]; groupLabel: string; commanders: number | null; disabled?: boolean; onPick: (position: number) => void; extra?: ReactNode; status: ReactNode
}) {
    const { t } = useTranslation("client")
    const roster = useRoster(commanders)
    const owned = commanders === null ? null : Math.min(commanders, MAX_COMMANDERS)
    return (
        <>
            <div className="gge-commander-grid" role="group" aria-label={groupLabel}>
                {tiles.map(tile => (
                    <button key={tile.position} type="button" className="gge-commander-tile" disabled={disabled} aria-pressed={tile.pressed}
                        title={tile.label} aria-label={tile.label} data-owned={tile.owned ? "" : undefined} data-beyond={tile.beyond ? "" : undefined}
                        onClick={() => onPick(tile.position)}>
                        {tile.order != null && <span className="gge-commander-order" aria-hidden>{tile.order}</span>}
                        <span>{tile.position}</span>
                    </button>
                ))}
                {extra}
            </div>
            {status}
            <p className="gge-commanders-roster">{roster}{owned !== null && owned < MAX_COMMANDERS && <> {t("plugins.commanderPicker.beyond")}</>}</p>
        </>
    )
}
