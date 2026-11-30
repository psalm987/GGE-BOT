import { eq, sql } from "drizzle-orm"
import { discordEventAlerts, discordEventById, type DiscordEventAlerts } from "@gge/contracts"
import { discordEventAlertsSent, users, type Db } from "@gge/db"
import type { ChannelOwnership } from "./discord-hub.ts"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * Two sightings whose end times are this close are one run of the event. An account reads the end time as the seconds
 * left plus its own clock, which differs by seconds between accounts, logins and runner restarts. A later run of an
 * event ends days after the last.
 */
const SAME_RUN_S = 3600

export function endsIn(ms: number) {
    if (ms < MINUTE / 2)
        return "a moment"
    if (ms >= DAY) {
        const days = Math.round(ms / DAY * 10) / 10
        return days === 1 ? "1 day" : `${days} days`
    }
    if (ms >= HOUR) {
        const hours = Math.round(ms / HOUR)
        return hours === 1 ? "1 hour" : `${hours} hours`
    }
    const minutes = Math.max(1, Math.round(ms / MINUTE))
    return minutes === 1 ? "1 minute" : `${minutes} minutes`
}

const plain = (text: string) => text.replace(/[`*\n]/g, "'")

export function eventStartLine({ eventId, serverLabel, endsAt, now, atLogin }: { eventId: number; serverLabel: string; endsAt: number; now: number; atLogin: boolean }) {
    const name = discordEventById(eventId)!.name
    return `\u{1F4E3} **${name}** ${atLogin ? "is on at" : "started on"} \`${plain(serverLabel)}\`, ends in ${endsIn(endsAt - now)}`
}

export const loadEventAlertPrefs = (db: Db) => async (ownerId: string): Promise<DiscordEventAlerts> => {
    const [user] = await db.select({ stored: users.discordEventAlerts }).from(users).where(eq(users.id, ownerId))
    return discordEventAlerts(user?.stored)
}

export const claimEventStart = (db: Db) => async (ownerId: string, serverId: number, eventId: number, endsAt: number) => {
    const claimed = await db.insert(discordEventAlertsSent).values({ userId: ownerId, serverId, eventId, endsAt: new Date(endsAt) })
        .onConflictDoUpdate({
            target: [discordEventAlertsSent.userId, discordEventAlertsSent.serverId, discordEventAlertsSent.eventId],
            set: { endsAt: sql`excluded.ends_at`, sentAt: sql`now()` },
            setWhere: sql`abs(extract(epoch from excluded.ends_at - ${discordEventAlertsSent.endsAt})) > ${SAME_RUN_S}`,
        })
        .returning({ eventId: discordEventAlertsSent.eventId })
    return claimed.length > 0
}

export type EventAlertsOptions = {
    prefs(ownerId: string): Promise<DiscordEventAlerts>
    ownership: ChannelOwnership
    claim(ownerId: string, serverId: number, eventId: number, endsAt: number): Promise<boolean>
    post(ownerId: string, channelId: string, line: string): void
    now?: () => number
    logger?: Pick<Console, "warn">
}

export type EventStart = { ownerId: string; channelId: string | null; serverId: number; serverLabel: string; eventId: number; endsAt: number; atLogin: boolean }

export class EventAlerts {
    private readonly options: EventAlertsOptions

    constructor(options: EventAlertsOptions) {
        this.options = options
    }

    async start({ ownerId, channelId, serverId, serverLabel, eventId, endsAt, atLogin }: EventStart) {
        const event = discordEventById(eventId)
        if (!channelId || !event)
            return
        try {
            if (!(await this.options.prefs(ownerId))[event.key])
                return
            if (!await this.options.ownership.has(ownerId, channelId))
                return
            if (!await this.options.claim(ownerId, serverId, eventId, endsAt))
                return
            this.options.post(ownerId, channelId, eventStartLine({ eventId, serverLabel, endsAt, now: (this.options.now ?? Date.now)(), atLogin }))
        } catch (error) {
            (this.options.logger ?? console).warn(`Couldn't alert to event ${eventId} starting: ${(error as Error).message ?? error}`)
        }
    }
}
