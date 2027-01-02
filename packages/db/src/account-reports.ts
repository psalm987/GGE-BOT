import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne, or } from "drizzle-orm"
import type { BanSnapshot, ReportKind } from "@gge/contracts"
import type { Db } from "./index.ts"
import { banReports, botLogs, botRuns, gameAccounts, pluginSettings, problemHours, proxies } from "./schema.ts"

const HOUR_MS = 60 * 60_000
/** How long before the bot last played its runs and refusals are kept in a report. */
const HISTORY_MS = { banned: 24 * HOUR_MS, removed: 14 * 24 * HOUR_MS } as const
const iso = (at: Date | null) => at?.toISOString() ?? null

type Reader = Pick<Db, "select">

/**
 * When the bot last played: the end of its latest run that got past login, leaving out the one that found the ban.
 * A bot that runs while its account is removed plays until then. A run the runner lost was closed only when the runner came back, so its last log line stands for its end.
 */
async function lastPlayed(db: Reader, accountId: string, { kind, runId: foundBy, detectedAt }: Pick<AccountReport, "kind" | "runId" | "detectedAt">) {
    const [run] = await db.select().from(botRuns)
        .where(and(eq(botRuns.accountId, accountId), isNotNull(botRuns.loggedInAt), foundBy === undefined ? undefined : ne(botRuns.id, foundBy)))
        .orderBy(desc(botRuns.id)).limit(1)
    if (run && !run.endedAt && kind === "removed")
        return detectedAt
    if (!run?.endedAt || run.endReason !== "runner_lost")
        return run?.endedAt ?? null
    const [line] = await db.select({ ts: botLogs.ts }).from(botLogs)
        .where(and(eq(botLogs.accountId, accountId), gte(botLogs.ts, run.startedAt), lt(botLogs.ts, run.endedAt)))
        .orderBy(desc(botLogs.ts)).limit(1)
    return line?.ts ?? run.endedAt
}

export type AccountReport = Pick<BanSnapshot, "reason" | "runnerVersion" | "humanize"> & {
    kind: ReportKind
    /** The run that found the ban. */
    runId?: number
    bannedUntil: Date | null
    detectedAt: Date
    /** The plugins that were on, with their options. Left out, they are read from the account's settings. */
    plugins?: BanSnapshot["plugins"]
    proxyId?: string | null
}

/** Saves what the account's bot was doing, with every log line still kept. A run already reported saves nothing. */
export async function saveAccountReport(db: Pick<Db, "select" | "insert">, account: typeof gameAccounts.$inferSelect,
    { kind, runId, reason, bannedUntil, detectedAt, plugins, proxyId, humanize, runnerVersion }: AccountReport) {
    const accountId = account.id
    const lastPlayedAt = await lastPlayed(db, accountId, { kind, runId, detectedAt })
    const since = new Date((lastPlayedAt ?? detectedAt).getTime() - HISTORY_MS[kind])
    const sinceHour = new Date(Math.floor(since.getTime() / HOUR_MS) * HOUR_MS)
    const runs = await db.select().from(botRuns)
        .where(and(eq(botRuns.accountId, accountId), or(isNull(botRuns.endedAt), gte(botRuns.endedAt, since)))).orderBy(asc(botRuns.id))
    const problems = await db.select().from(problemHours)
        .where(and(eq(problemHours.accountId, accountId), gte(problemHours.hour, sinceHour))).orderBy(asc(problemHours.hour), asc(problemHours.id))
    const lines = await db.select().from(botLogs).where(eq(botLogs.accountId, accountId)).orderBy(asc(botLogs.id))
    const settings = await db.select().from(pluginSettings).where(eq(pluginSettings.accountId, accountId)).orderBy(asc(pluginSettings.pluginKey))
    const [proxy] = proxyId ? await db.select({ id: proxies.id, label: proxies.label, hostHint: proxies.hostHint }).from(proxies).where(eq(proxies.id, proxyId)) : []

    const optionsOf = (enabled: boolean) => Object.fromEntries(settings.filter(row => row.enabled === enabled).map(row => [row.pluginKey, row.options as Record<string, unknown>]))
    const on = plugins ?? optionsOf(true)
    const snapshot: BanSnapshot = {
        version: 1, reason, runnerVersion, humanize, plugins: on,
        offPlugins: Object.fromEntries(Object.entries(optionsOf(false)).filter(([key]) => !(key in on))),
        schedule: account.schedule ?? null, externalEvent: account.externalEvent, proxy: proxy ?? null,
        // The run that found the ban may be closed by now or not; it is always saved as open.
        runs: runs.map(({ id, startedAt, loggedInAt, endedAt, endReason, error }) => ({
            id, startedAt: startedAt.toISOString(), loggedInAt: iso(loggedInAt),
            ...(id === runId ? { endedAt: null, endReason: null, error: null } : { endedAt: iso(endedAt), endReason, error }),
        })),
        problems: problems.map(({ hour, plugin, command, error, count }) => ({ hour: hour.toISOString(), plugin, command, error, count })),
        logs: lines.map(({ ts, level, message, parts, plugin }) => ({ ts: ts.toISOString(), level, message, parts, plugin })),
    }
    await db.insert(banReports)
        .values({ kind, accountId, ownerId: account.ownerId, accountName: account.name, serverId: account.serverId, runId: runId ?? null, detectedAt, bannedUntil, lastPlayedAt, snapshot })
        .onConflictDoNothing({ target: banReports.runId })
}
