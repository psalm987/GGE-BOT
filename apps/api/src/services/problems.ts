import { and, desc, eq, gte, lt, min, sql } from "drizzle-orm"
import { gameAccounts, problemHours, servers, users, type Db } from "@gge/db"
import { PROBLEM_ACCOUNTS_MAX, PROBLEM_GROUPS_MAX, PROBLEM_RANGES, type ProblemAccountsInput, type ProblemRange, type ProblemsInput, type ProblemsOverview } from "@gge/contracts"

type Reader = Pick<Db, "select" | "selectDistinct">
const HOUR_MS = 3600_000

/** Where the range and the equally long period before it start, both on a whole hour. */
function periods(range: ProblemRange, now: Date) {
    const length = PROBLEM_RANGES[range] * HOUR_MS
    const from = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS - length)
    return { from, before: new Date(from.getTime() - length) }
}

const sum = (condition: ReturnType<typeof gte>) => sql<number>`coalesce(sum(${problemHours.count}) filter (where ${condition}), 0)`.mapWith(Number)

/** The game's refusals across accounts, by plugin, command and error, beside the period before. */
export async function problemsOverview(db: Reader, { range, plugin, serverId }: typeof ProblemsInput._output, now = new Date()): Promise<ProblemsOverview> {
    const { from, before } = periods(range, now)
    const onServer = serverId === undefined ? undefined : eq(gameAccounts.serverId, serverId)
    const inRange = gte(problemHours.hour, from)
    const counted = sum(inRange)
    const accounts = sql<number>`count(distinct ${problemHours.accountId}) filter (where ${inRange})`.mapWith(Number)
    const [[first], groups, plugins] = await Promise.all([
        db.select({ since: min(problemHours.hour) }).from(problemHours),
        db.select({
            plugin: problemHours.plugin, command: problemHours.command, error: problemHours.error,
            accounts, count: counted, previous: sum(lt(problemHours.hour, from)), lastHour: sql<Date>`max(${problemHours.hour})`.mapWith(problemHours.hour),
            total: sql<number>`count(*) over ()`.mapWith(Number),
        }).from(problemHours).innerJoin(gameAccounts, eq(gameAccounts.id, problemHours.accountId))
            .where(and(gte(problemHours.hour, before), onServer, plugin ? eq(problemHours.plugin, plugin) : undefined))
            .groupBy(problemHours.plugin, problemHours.command, problemHours.error)
            .having(sql`${counted} > 0`)
            .orderBy(desc(accounts), desc(counted), problemHours.plugin, problemHours.command, problemHours.error)
            .limit(PROBLEM_GROUPS_MAX),
        db.selectDistinct({ plugin: problemHours.plugin }).from(problemHours).innerJoin(gameAccounts, eq(gameAccounts.id, problemHours.accountId))
            .where(and(inRange, onServer)).orderBy(problemHours.plugin),
    ])
    const since = first?.since ?? null
    // Counting may have begun inside the range, which would make its rate look too low.
    const start = Math.max(from.getTime(), since?.getTime() ?? 0)
    return {
        since,
        hours: Math.max(1, (now.getTime() - start) / HOUR_MS),
        previousHours: since && since <= before ? PROBLEM_RANGES[range] : null,
        groups: groups.map(({ total: _, ...group }) => group),
        total: groups[0]?.total ?? 0,
        plugins: plugins.map(row => row.plugin),
    }
}

/** The accounts one kind of refusal came from in the range, most refusals first. */
export async function problemAccounts(db: Reader, { range, plugin, command, error, serverId }: typeof ProblemAccountsInput._output, now = new Date()) {
    const refusals = sql<number>`sum(${problemHours.count})`.mapWith(Number)
    return db.select({
        accountId: gameAccounts.id, name: gameAccounts.name, ownerId: users.id, owner: users.username, serverLabel: servers.label,
        count: refusals, lastHour: sql<Date>`max(${problemHours.hour})`.mapWith(problemHours.hour),
    }).from(problemHours)
        .innerJoin(gameAccounts, eq(gameAccounts.id, problemHours.accountId))
        .innerJoin(users, eq(users.id, gameAccounts.ownerId))
        .innerJoin(servers, eq(servers.id, gameAccounts.serverId))
        .where(and(
            gte(problemHours.hour, periods(range, now).from), eq(problemHours.plugin, plugin), eq(problemHours.command, command), eq(problemHours.error, error),
            serverId === undefined ? undefined : eq(gameAccounts.serverId, serverId),
        ))
        .groupBy(gameAccounts.id, users.id, servers.label)
        .orderBy(desc(refusals), gameAccounts.name).limit(PROBLEM_ACCOUNTS_MAX)
}
