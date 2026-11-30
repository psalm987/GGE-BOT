import { and, eq, lt, sql } from "drizzle-orm"
import { discordEventAlerts, discordEventById, type DiscordEventAlerts } from "@gge/contracts"
import { discordEventAlertsSent, users, type Db } from "@gge/db"
import type { ChannelOwnership } from "./discord-hub.ts"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * A sighting starts a new run only once the stored run ended longer ago than this. It covers the seconds by which
 * accounts' clocks differ and the 30 s after its end time at which the bot's backstop stops an event that a later list
 * starts again. Any end time a sighting brings while the stored run is still on is that run moved, which the game does
 * over a maintenance.
 */
const ENDED_GRACE_MS = 5 * MINUTE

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

/** One account seeing an event running, at `now`. */
export type Sighting = { ownerId: string; serverId: number; eventId: number; endsAt: number; now: number }

const sentRow = ({ ownerId, serverId, eventId }: Sighting) => and(
    eq(discordEventAlertsSent.userId, ownerId), eq(discordEventAlertsSent.serverId, serverId), eq(discordEventAlertsSent.eventId, eventId),
)

/**
 * True when the sighting is a run nobody alerted yet, which it then holds with `sent_at` = `now`. Otherwise it is the
 * stored run, whose end time it moves to the one it read.
 */
export const claimEventStart = (db: Db) => async (sighting: Sighting) => {
    const { ownerId, serverId, eventId, endsAt, now } = sighting
    const claimed = await db.insert(discordEventAlertsSent).values({ userId: ownerId, serverId, eventId, endsAt: new Date(endsAt), sentAt: new Date(now) })
        .onConflictDoUpdate({
            target: [discordEventAlertsSent.userId, discordEventAlertsSent.serverId, discordEventAlertsSent.eventId],
            set: { endsAt: sql`excluded.ends_at`, sentAt: sql`excluded.sent_at` },
            setWhere: lt(discordEventAlertsSent.endsAt, new Date(now - ENDED_GRACE_MS)),
        })
        .returning({ eventId: discordEventAlertsSent.eventId })
    if (claimed.length)
        return true
    await db.update(discordEventAlertsSent).set({ endsAt: new Date(endsAt) }).where(sentRow(sighting))
    return false
}

/** Gives back a claim whose line didn't go out, so the next sighting of the run alerts. A later claim is left alone. */
export const releaseEventStart = (db: Db) => async (sighting: Sighting) => {
    await db.delete(discordEventAlertsSent).where(and(sentRow(sighting), eq(discordEventAlertsSent.sentAt, new Date(sighting.now))))
}

export type EventAlertsOptions = {
    prefs(ownerId: string): Promise<DiscordEventAlerts>
    ownership: ChannelOwnership
    claim(sighting: Sighting): Promise<boolean>
    release(sighting: Sighting): Promise<void>
    /** Resolves whether the line went out. */
    post(ownerId: string, channelId: string, line: string): Promise<boolean>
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
            const sighting = { ownerId, serverId, eventId, endsAt, now: (this.options.now ?? Date.now)() }
            if (!await this.options.claim(sighting))
                return
            if (!await this.options.post(ownerId, channelId, eventStartLine({ eventId, serverLabel, endsAt, now: sighting.now, atLogin })))
                await this.options.release(sighting)
        } catch (error) {
            (this.options.logger ?? console).warn(`Couldn't alert to event ${eventId} starting: ${(error as Error).message ?? error}`)
        }
    }
}
