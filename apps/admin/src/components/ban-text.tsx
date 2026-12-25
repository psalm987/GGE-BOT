import { Typography } from "antd"
import dayjs from "dayjs"
import { useTranslation } from "react-i18next"
import type { BanAttacks } from "@gge/contracts"

type AdminText = ReturnType<typeof useTranslation<"admin">>["t"]

export const when = (at: Date) => dayjs(at).format("D MMM YYYY HH:mm")

/** How long a ban lasts from when the bot met it: in days, or in hours when it is under two days. */
export function banLength(t: AdminText, from: Date, until: Date) {
    const hours = Math.max(0, Math.round((until.getTime() - from.getTime()) / 3600_000))
    return hours < 48 ? t("bans.hours", { count: hours }) : t("bans.days", { count: Math.round(hours / 24) })
}

/** Attacks in the last hour of play; a floor when older lines were dropped. */
export function AttackCount({ attacks }: { attacks: BanAttacks | null }) {
    const { t } = useTranslation("admin")
    if (!attacks)
        return <Typography.Text type="secondary">{t("bans.unknown")}</Typography.Text>
    return attacks.atLeast ? t("bans.atLeast", { n: attacks.count }) : attacks.count
}
