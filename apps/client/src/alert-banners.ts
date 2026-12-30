import type { AlertSeverity } from "@gge/ui"
import type { Alerts, PlayerAnnouncement } from "@gge/contracts"

const HOUR_MS = 60 * 60 * 1000

/** What is left of an account's time, in the unit a person would say it in: hours on its last day, else days. */
export type TimeLeft = { unit: "days" | "hours"; count: number }

export type BannerScope = "accounts" | "account"

/** One banner's meaning, before it is put into words. */
export type BannerModel = { id: string; severity: AlertSeverity } & (
    /** Accounts whose time ends soon, the first to end first. */
    | { kind: "ending"; accounts: { id: string; name: string }[]; isTrial: boolean; endsAt: Date; left: TimeLeft }
    | { kind: "noLicence"; unused: number }
    | { kind: "overLimit"; stopped: number; limit: number }
    | { kind: "attention"; accounts: { id: string; name: string }[] }
    | { kind: "blockedPlugin"; plugin: string; reason: string }
    | { kind: "points"; balance: number }
    | { kind: "announcement"; announcement: PlayerAnnouncement }
)

const RANK: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 }

export function timeLeft(endsAt: Date, daysLeft: number, now: Date): TimeLeft {
    if (daysLeft > 1)
        return { unit: "days", count: daysLeft }
    return { unit: "hours", count: Math.max(1, Math.ceil((endsAt.getTime() - now.getTime()) / HOUR_MS)) }
}

function licenceBanner({ ending, noLicence }: Alerts, now: Date): BannerModel | undefined {
    if (noLicence)
        return { id: "licence", severity: "critical", kind: "noLicence", unused: noLicence.unused }
    const first = ending?.accounts[0]
    if (!ending || !first)
        return undefined
    return {
        id: "licence", severity: ending.daysLeft <= 1 ? "critical" : "warning", kind: "ending",
        accounts: ending.accounts, isTrial: first.isTrial, endsAt: first.endsAt, left: timeLeft(first.endsAt, ending.daysLeft, now),
    }
}

/**
 * The banners to show, most urgent first. Within one severity the player's licences lead, then their accounts,
 * then announcements, and the points nudge comes last. `attention` is the accounts that need their owner now.
 * Inside one account's Command Center (`scope` "account") the banners about the whole account list are left out.
 */
export function bannerModels(alerts: Alerts | undefined, attention: { id: string; name: string }[], now: Date, scope: BannerScope = "accounts"): BannerModel[] {
    const banners: BannerModel[] = []
    const licence = alerts && licenceBanner(alerts, now)
    if (licence)
        banners.push(licence)
    if (alerts?.overLimit && scope === "accounts")
        banners.push({ id: "over-limit", severity: "warning", kind: "overLimit", stopped: alerts.overLimit.counted - alerts.overLimit.limit, limit: alerts.overLimit.limit })
    if (attention.length && scope === "accounts")
        banners.push({ id: "attention", severity: "warning", kind: "attention", accounts: attention })
    for (const { key, reason } of alerts?.blockedPlugins ?? [])
        banners.push({ id: `blocked-${key}`, severity: "warning", kind: "blockedPlugin", plugin: key, reason })
    for (const announcement of alerts?.announcements ?? [])
        banners.push({ id: announcement.id, severity: announcement.severity, kind: "announcement", announcement })
    if (alerts?.points)
        banners.push({ id: "points", severity: "info", kind: "points", balance: alerts.points.balance })
    return banners.toSorted((a, b) => RANK[a.severity] - RANK[b.severity])
}

/** A day and time in the viewer's language and time zone; the year only when it isn't this year's. */
export function formatWhen(date: Date, locale: string, now: Date, { time = true, timeZone }: { time?: boolean; timeZone?: string } = {}) {
    const year = (d: Date) => new Intl.DateTimeFormat("en", { year: "numeric", timeZone }).format(d)
    return new Intl.DateTimeFormat(locale, {
        day: "numeric", month: "short", timeZone,
        ...(year(date) !== year(now) && { year: "numeric" }),
        ...(time && { hour: "2-digit", minute: "2-digit" }),
    }).format(date)
}
