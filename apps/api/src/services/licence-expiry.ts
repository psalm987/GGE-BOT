import { createHash } from "node:crypto"
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm"
import type { FastifyBaseLogger } from "fastify"
import type { NotificationContent } from "@gge/contracts"
import { gameAccounts, gameLoginHash, billedColumn, insertNotification, isBillingLive, licences, users, type Db } from "@gge/db"

const DAY_MS = 24 * 60 * 60 * 1000

export const LICENCE_EXPIRY = {
    pollMs: 5 * 60_000,
    /** Days before the end of an account's time that its owner is reminded, nearest first, and the column that marks it done. */
    reminders: [{ days: 1, marker: "reminded1At" }, { days: 7, marker: "reminded7At" }],
    /** A reminder that goes out takes in accounts due this much later, because licences bought together start minutes apart. */
    togetherMs: 60 * 60_000,
    /** Time that ended longer ago than this is not announced: the sweeper was off, or billing was. */
    endedLookbackDays: 7,
    /** First key of the advisory lock a sweep takes per user; the second is the hash of the user id. */
    lockKey: 0x4c494345,
} as const

type LicenceRow = typeof licences.$inferSelect
type Marker = "reminded1At" | "reminded7At" | "endedNoticeAt"
/** One game account's unbroken time: `last` is the licence it ends with, whose markers say what its owner was told. */
type Run = { name: string; start: number; end: number; last: LicenceRow }
type Notice = { content: NotificationContent; told: LicenceRow[]; markers: Marker[] }

/** The run of time that covers `now`, or the last one; null for a login that has none or waits for its first sign-in. */
function latestRun(name: string, held: LicenceRow[], now: number): Run | null {
    if (held.some(licence => !licence.startsAt))
        return null
    let run = null as Run | null
    for (const licence of held.toSorted((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime())) {
        const [start, end] = [licence.startsAt!.getTime(), licence.endsAt!.getTime()]
        if (run && start <= run.end)
            run = end > run.end ? { ...run, end, last: licence } : run
        else if (!run || run.end <= now)
            run = { name, start, end, last: licence }
    }
    return run
}

const soonestFirst = (runs: Run[]) => runs.toSorted((a, b) => a.end - b.end)
const ends = (runs: Run[]) => runs.map(({ name, end }) => ({ name, endsAt: new Date(end).toISOString() }))

/** What a player should hear at `now` about the ends of their accounts' time. Each kind is one message that names every account it is about. */
export function licenceNotices(runs: Run[], now: number): Notice[] {
    const notices: Notice[] = []
    let untold = soonestFirst(runs.filter(run => run.end > now))
    LICENCE_EXPIRY.reminders.forEach(({ days, marker }, i) => {
        // A run that was never this long isn't told on its first day that it ends in as many days.
        const within = (extraMs: number) => untold.filter(run => run.last[marker] === null && run.end - now <= days * DAY_MS + extraMs && run.end - run.start > days * DAY_MS)
        if (!within(0).length)
            return
        const due = within(LICENCE_EXPIRY.togetherMs)
        untold = untold.filter(run => !due.includes(run))
        notices.push({
            content: { kind: "plan_expiring", data: { endsAt: new Date(due[0]!.end).toISOString(), daysLeft: Math.ceil((due[0]!.end - now) / DAY_MS), accounts: ends(due) } },
            told: due.map(run => run.last),
            // The nearest reminder makes the earlier ones pointless.
            markers: LICENCE_EXPIRY.reminders.slice(i).map(reminder => reminder.marker),
        })
    })
    const ended = soonestFirst(runs.filter(run => run.end <= now && now - run.end <= LICENCE_EXPIRY.endedLookbackDays * DAY_MS && !run.last.endedNoticeAt))
    if (ended.length)
        notices.push({ content: { kind: "plan_expired", data: { endedAt: new Date(ended.at(-1)!.end).toISOString(), accounts: ends(ended) } }, told: ended.map(run => run.last), markers: ["endedNoticeAt"] })
    return notices
}

/**
 * Tells players that game accounts' time is about to end, or has. It only notifies: the runner stops a bot at the end of its
 * time and starts it again when time is added. Does nothing while billing is off, or for a user it is off for.
 * Several API processes may run it at once; each player is handled by one of them at a time, and each licence is marked with
 * what its player was told, so nothing is sent twice.
 */
export function createLicenceExpirySweeper({ db, log }: { db: Db; log: FastifyBaseLogger }) {
    async function sweepUser(userId: string, now: Date) {
        return db.transaction(async tx => {
            const { rows: [lock] } = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(${LICENCE_EXPIRY.lockKey}, hashtext(${userId}::text)) as locked`)
            if (!lock?.locked)
                return 0
            const accounts = await tx.select({ serverId: gameAccounts.serverId, name: gameAccounts.name }).from(gameAccounts)
                .where(eq(gameAccounts.ownerId, userId)).orderBy(asc(gameAccounts.createdAt))
            const held = await tx.select().from(licences).where(and(eq(licences.usedBy, userId), isNotNull(licences.usedAt), isNull(licences.revokedAt)))
            const licencesOn = Map.groupBy(held, licence => licence.accountHash)
            // By login, so a main and its event twin are named once, and a login with no account left not at all.
            const names = new Map(accounts.map(account => [gameLoginHash(account), account.name]))
            const runs = [...names].flatMap(([hash, name]) => latestRun(name, licencesOn.get(hash) ?? [], now.getTime()) ?? [])
            const notices = licenceNotices(runs, now.getTime())
            for (const { content, told, markers } of notices) {
                const ids = told.map(licence => licence.id).sort()
                const about = createHash("sha256").update(ids.join()).digest("hex")
                await insertNotification(tx, { userId, ...content, dedupKey: `${content.kind}:${markers[0]}:${about}` })
                await tx.update(licences).set(Object.fromEntries(markers.map(marker => [marker, now]))).where(inArray(licences.id, ids))
            }
            return notices.length
        })
    }

    /** One round over every player with a licence that ends within the reminder window or ended within the lookback. */
    async function tick(now = new Date()) {
        if (!await isBillingLive(db))
            return
        const windowMs = Math.max(...LICENCE_EXPIRY.reminders.map(({ days }) => days)) * DAY_MS + LICENCE_EXPIRY.togetherMs
        const due = await db.selectDistinct({ userId: users.id }).from(licences)
            .innerJoin(users, eq(users.id, licences.usedBy))
            .where(and(
                billedColumn, eq(users.status, "active"), isNull(licences.revokedAt),
                gt(licences.endsAt, new Date(now.getTime() - LICENCE_EXPIRY.endedLookbackDays * DAY_MS)),
                lte(licences.endsAt, new Date(now.getTime() + windowMs)),
            ))
        let sent = 0
        for (const { userId } of due)
            sent += await sweepUser(userId, now)
        if (sent)
            log.info({ notifications: sent }, "licence expiry notifications sent")
    }

    let timer: NodeJS.Timeout | undefined
    let running: Promise<void> | undefined
    return {
        tick,
        start() {
            timer ??= setInterval(() => {
                running ??= tick().catch(error => log.error({ err: error }, "licence expiry sweep failed")).finally(() => { running = undefined })
            }, LICENCE_EXPIRY.pollMs)
        },
        /** Stops sweeping and waits for a round in progress. */
        async stop() {
            clearInterval(timer)
            timer = undefined
            await running
        },
    }
}

export type LicenceExpirySweeper = ReturnType<typeof createLicenceExpirySweeper>
