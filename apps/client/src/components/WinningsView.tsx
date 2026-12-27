import { Empty } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { IconId, WheelPrizeKind, WheelWinnings } from "@gge/contracts"
import { Icon } from "@gge/ui"
import type { ArtIndex } from "../store/store-art.ts"
import { prizeGroups, type PrizeTile } from "../wheel-winnings-model.ts"
import "./wheel-winnings.css"

/** What stands in for a prize the app has no picture of. */
const KIND_ICON: Record<WheelPrizeKind, IconId> = {
    relic: "gems", equipment: "mail-shirt", buildItem: "hammer-nails", box: "locked-chest", currency: "two-coins", unit: "swordman", building: "fountain", other: "present",
}

function PrizeItem({ tile, kind }: { tile: PrizeTile; kind: WheelPrizeKind }) {
    const { t, i18n } = useTranslation("client")
    const [failed, setFailed] = useState<string>()
    const number = new Intl.NumberFormat(i18n.language)
    return (
        <li className="gge-win">
            <span className="gge-win-art">
                {tile.picture && tile.picture !== failed
                    ? <img src={tile.picture} alt="" width={64} height={64} loading="lazy" decoding="async" onError={() => setFailed(tile.picture)} />
                    : <Icon icon={KIND_ICON[kind]} size={48} />}
            </span>
            <strong className="gge-win-amount">{`×${number.format(tile.amount)}`}</strong>
            <span className="gge-win-name" lang="en" dir="auto">{tile.name}</span>
            <span className="gge-win-times">{t("wheelWins.wins", { formatted: number.format(tile.wins) })}</span>
        </li>
    )
}

/** What the wheels won, as figures and a picture of each prize by kind. */
export function WinningsView({ winnings, art, base }: { winnings: WheelWinnings; art: ArtIndex; base: string }) {
    const { t, i18n } = useTranslation("client")
    const number = new Intl.NumberFormat(i18n.language)
    if (winnings.since === null)
        return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("wheelWins.none")} />
    const since = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(winnings.since))
    return (
        <>
            <dl className="gge-win-figures">
                <div><dt>{t("wheelWins.prizes")}</dt><dd>{number.format(winnings.wins)}</dd></div>
                <div><dt>{t("wheelWins.tickets")}</dt><dd>{number.format(winnings.tickets)}</dd></div>
                <div><dt>{t("wheelWins.since")}</dt><dd>{since}</dd></div>
            </dl>
            {winnings.prizes.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("wheelWins.noneInPeriod")} />}
            {prizeGroups(winnings.prizes, art.prizeArt, base).map(({ kind, tiles }) => (
                <section key={kind} className="gge-win-group">
                    <h3 className="gge-display">{t(`wheelWins.kind.${kind}`)}</h3>
                    <ul className="gge-win-grid">{tiles.map(tile => <PrizeItem key={tile.id} tile={tile} kind={kind} />)}</ul>
                </section>
            ))}
        </>
    )
}
