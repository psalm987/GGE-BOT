import { Progress, Tag, Typography } from "antd"
import { useTranslation } from "react-i18next"
import type { RiftStatus } from "@gge/contracts"
import { ParchmentCard } from "@gge/ui"
import { bossNameKey, pointsShare, riftRows, type RiftYou } from "../rift-model.ts"
import "./rift.css"

const YOU_COLOR: Record<NonNullable<RiftYou>, string | undefined> = { reached: "green", current: "blue", notYet: undefined }

/**
 * The Rift Raid boss as the bot last read it (`status.rift`): its name and level, its health, the player's points on the
 * level against what the level's rewards need, and the boss's reward ladder with where the player stands on it.
 */
export function RiftCard({ status }: { status: RiftStatus | null }) {
    const { t, i18n } = useTranslation("client")
    const { t: tb } = useTranslation("bot")
    const number = new Intl.NumberFormat(i18n.language)
    const title = t("rift.card.title")
    if (!status) {
        return (
            <ParchmentCard title={title}>
                <Typography.Text type="secondary">{t("rift.card.unseen")}</Typography.Text>
            </ParchmentCard>
        )
    }
    const share = pointsShare(status)
    const name = i18n.exists(bossNameKey(status.bossId), { ns: "bot" }) ? tb(bossNameKey(status.bossId)) : `#${status.bossId}`
    const pointsText = status.needed === null ? number.format(status.points) : t("rift.card.pointsOf", { points: number.format(status.points), needed: number.format(status.needed) })
    const rows = riftRows(status)
    return (
        <ParchmentCard title={title} extra={status.onlyLevelRewards ? <Tag style={{ marginInlineEnd: 0 }}>{t("rift.card.onlyLevelRewards")}</Tag> : undefined}>
            <p className="gge-live-castle-line">
                <span className="gge-live-castle-name">{name}</span>
                {status.level !== null && <>{" · "}<span>{t("rift.card.level", { level: status.level })}</span></>}
            </p>
            {!status.active && <Typography.Paragraph type="secondary">{t("rift.card.waiting")}</Typography.Paragraph>}
            <dl className="gge-rift-figures">
                <div>
                    <dt>{t("rift.card.health")}</dt>
                    <dd>
                        {number.format(status.health)}%
                        <Progress percent={status.health} showInfo={false} size="small" aria-label={t("rift.card.health")} />
                    </dd>
                </div>
                <div>
                    <dt>{t("rift.card.points")}</dt>
                    <dd>
                        {pointsText}
                        {share !== null && <Progress percent={share} showInfo={false} size="small" aria-label={t("rift.card.points")} />}
                    </dd>
                </div>
            </dl>
            {rows.length > 0 && (
                <table className="gge-rift-table">
                    <caption className="gge-rift-caption">{t("rift.ladder.caption")}</caption>
                    <thead>
                        <tr>
                            <th scope="col">{t("rift.ladder.level")}</th>
                            <th scope="col" className="gge-num">{t("rift.ladder.minPoints")}</th>
                            <th scope="col" className="gge-num">{t("rift.ladder.troops")}</th>
                            <th scope="col" className="gge-num">{t("rift.ladder.riftCoins")}</th>
                            <th scope="col">{t("rift.ladder.lootBox")}</th>
                            <th scope="col">{t("rift.ladder.you")}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map(row => (
                            <tr key={row.level} data-you={row.you ?? undefined}>
                                <th scope="row" data-label={t("rift.ladder.level")}>{number.format(row.level)}</th>
                                <td data-label={t("rift.ladder.minPoints")} className="gge-num">{number.format(row.minPoints)}</td>
                                <td data-label={t("rift.ladder.troops")} className="gge-num">{row.troops ? number.format(row.troops) : "—"}</td>
                                <td data-label={t("rift.ladder.riftCoins")} className="gge-num">{row.riftCoins ? number.format(row.riftCoins) : "—"}</td>
                                <td data-label={t("rift.ladder.lootBox")}>{row.lootBox ? t("rift.ladder.yes") : "—"}</td>
                                <td data-label={t("rift.ladder.you")}>
                                    {row.you ? <Tag color={YOU_COLOR[row.you]} style={{ marginInlineEnd: 0 }}>{t(`rift.ladder.${row.you}`)}</Tag> : "—"}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </ParchmentCard>
    )
}
