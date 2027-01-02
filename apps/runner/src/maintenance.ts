import { and, eq, isNotNull, lt, or, sql, type SQL } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import {
    auditLog, banReports, botLogs, botRuns, centrifugoOutbox, discordChannelCodes, emailTokens, loginChallenges, loginHolds, notifications, problemHours, runnerWarnings, sessions, storeRequests, type Db,
} from "@gge/db"
import { LOG_RETENTION, REPORT_KINDS } from "@gge/contracts"

/** Centrifugo deletes outbox rows as it delivers them. Older rows mean it is down, and its clients refetch on reconnect anyway. */
export const OUTBOX_MAX_AGE_MS = 3600_000
/** A read notification is kept this long, and any notification no longer than `anyDays`. */
export const NOTIFICATION_RETENTION = { readDays: 30, anyDays: 180 }
export const EMAIL_TOKEN_GRACE_DAYS = 1
/** How long a game login's name outlives its last wait. The privacy policy states it. */
export const LOGIN_HOLD_GRACE_DAYS = 1
export const RUN_RETENTION_DAYS = 90
/** Two 7-day periods to compare, and the hour under way. */
export const PROBLEM_HISTORY_DAYS = 15
/** Per kind of report. A removed account's is only for looking into a fault, so it goes sooner. The privacy policy states both. */
export const REPORT_RETENTION_DAYS = { banned: 365, removed: 14 } as const
export const WARNING_RETENTION_DAYS = 14
export const STORE_REQUEST_RETENTION_DAYS = 1
/** Rows one delete statement may remove, so an hour's prune never holds a long lock. */
export const PRUNE_BATCH = 5000

export type Prune = { name: string; run: () => Promise<number> }

const ago = (unit: "days" | "secs", n: number) => sql`now() - make_interval(${sql.raw(unit)} => ${n})`

type WithId = PgTable & { id: unknown }

/** Deletes the rows `where` selects, `batch` at a time, and returns how many went. */
async function purge(db: Db, table: WithId, where: SQL, batch: number) {
    let total = 0
    for (;;) {
        const { rowCount } = await db.execute(sql`delete from ${table} where id in (select id from ${table} where ${where} limit ${batch})`)
        total += rowCount ?? 0
        if ((rowCount ?? 0) < batch)
            return total
    }
}

export const prunes = (db: Db, { auditDays = 365, batch = PRUNE_BATCH } = {}): Prune[] => [
    { name: "sessions", run: () => purge(db, sessions, lt(sessions.expiresAt, sql`now()`), batch) },
    { name: "email_tokens", run: () => purge(db, emailTokens, lt(emailTokens.expiresAt, ago("days", EMAIL_TOKEN_GRACE_DAYS)), batch) },
    { name: "login_challenges", run: () => purge(db, loginChallenges, lt(loginChallenges.expiresAt, sql`now()`), batch) },
    {
        // Keyed by server and account name, with one row a login, so it needs no batches.
        name: "login_holds",
        run: async () => (await db.delete(loginHolds).where(lt(loginHolds.nextLoginAt, ago("days", LOGIN_HOLD_GRACE_DAYS)))).rowCount ?? 0,
    },
    { name: "audit_log", run: () => purge(db, auditLog, lt(auditLog.ts, ago("days", auditDays)), batch) },
    {
        name: "bot_runs",
        run: () => purge(db, botRuns, and(lt(botRuns.startedAt, ago("days", RUN_RETENTION_DAYS)), isNotNull(botRuns.endedAt))!, batch),
    },
    { name: "bot_logs_old", run: () => purge(db, botLogs, lt(botLogs.ts, ago("days", LOG_RETENTION.days)), batch) },
    {
        name: "bot_logs_over_cap",
        run: () => purge(db, botLogs, sql`ts < ${ago("secs", LOG_RETENTION.hours * 3600)} and id in (
            select id from (select id, row_number() over (partition by account_id order by id desc) as n from ${botLogs}) ranked
            where n > ${LOG_RETENTION.perAccount})`, batch),
    },
    { name: "problem_hours", run: () => purge(db, problemHours, lt(problemHours.hour, ago("days", PROBLEM_HISTORY_DAYS)), batch) },
    ...REPORT_KINDS.map(kind => ({
        name: `${kind}_reports`,
        run: () => purge(db, banReports, and(eq(banReports.kind, kind), lt(banReports.detectedAt, ago("days", REPORT_RETENTION_DAYS[kind])))!, batch),
    })),
    { name: "runner_warnings", run: () => purge(db, runnerWarnings, lt(runnerWarnings.ts, ago("days", WARNING_RETENTION_DAYS)), batch) },
    {
        name: "notifications",
        run: () => purge(db, notifications, or(
            and(isNotNull(notifications.readAt), lt(notifications.createdAt, ago("days", NOTIFICATION_RETENTION.readDays))),
            lt(notifications.createdAt, ago("days", NOTIFICATION_RETENTION.anyDays)),
        )!, batch),
    },
    { name: "discord_channel_codes", run: () => purge(db, discordChannelCodes, lt(discordChannelCodes.createdAt, ago("days", 1)), batch) },
    { name: "store_requests", run: () => purge(db, storeRequests, lt(storeRequests.createdAt, ago("days", STORE_REQUEST_RETENTION_DAYS)), batch) },
    { name: "centrifugo_outbox", run: () => purge(db, centrifugoOutbox, lt(centrifugoOutbox.createdAt, ago("secs", OUTBOX_MAX_AGE_MS / 1000)), batch) },
]

/** Runs every prune in order. One that throws is logged and the rest still run. */
export async function runPrunes(list: Prune[], log: Pick<Console, "log" | "error"> = console) {
    const deleted: Record<string, number> = {}
    for (const { name, run } of list)
        try {
            deleted[name] = await run()
        } catch (error) {
            log.error(`prune ${name} failed`, error)
        }
    const total = Object.values(deleted).reduce((a, b) => a + b, 0)
    if (total)
        log.log(`pruned ${total} rows: ${Object.entries(deleted).filter(([, n]) => n).map(([name, n]) => `${name} ${n}`).join(", ")}`)
    return deleted
}
