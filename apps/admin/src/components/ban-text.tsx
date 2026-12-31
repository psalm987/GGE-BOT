import { Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { BanAttacks, BanRow } from "@gge/contracts"

export const when = (at: Date) => dayjs(at).format("D MMM YYYY HH:mm")

/** "7 days" or "1 hour" in the language's own words and plural form. */
export const duration = (language: string, count: number, unit: "hour" | "day") =>
    new Intl.NumberFormat(language, { style: "unit", unit, unitDisplay: "long" }).format(count)

/** How long a ban lasts from when the bot met it: in days, or in hours when it is under two days. */
export function banLength(language: string, from: Date, until: Date) {
    const hours = Math.max(0, Math.round((until.getTime() - from.getTime()) / 3600_000))
    return hours < 48 ? duration(language, hours, "hour") : duration(language, Math.round(hours / 24), "day")
}

/** The banned account: a link to it, or its name alone once the player removed it. */
export function BannedAccount({ ban }: { ban: Pick<BanRow, "account" | "accountId" | "accountRemoved" | "ownerId"> }) {
    const { t } = useTranslation("admin")
    if (ban.accountRemoved)
        return <>{ban.account} <Tag>{t("bans.accountRemoved")}</Tag></>
    return <Link to={`/users/${ban.ownerId}?tab=accounts&account=${ban.accountId}`}>{ban.account}</Link>
}

/** Attacks in the last hour of play; a floor when older lines were dropped. */
export function AttackCount({ attacks }: { attacks: BanAttacks | null }) {
    const { t } = useTranslation("admin")
    if (!attacks)
        return <Typography.Text type="secondary">{t("bans.unknown")}</Typography.Text>
    return attacks.atLeast ? t("bans.atLeast", { n: attacks.count }) : attacks.count
}
