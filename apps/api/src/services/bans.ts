import { and, count, desc, eq, gt, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm"
import { auditLog, banReports, gameAccounts, pluginCatalog, pluginSettings, servers, users, type Db } from "@gge/db"
import { BAN_SHARE_MIN, LOG_RETENTION, type BanAttacks, type BanReport, type BansInput, type BansPage, type BanShares, type ReportKind } from "@gge/contracts"
import { fail } from "../errors.ts"
import { ATTACK_KEY } from "./logs.ts"
import { contains } from "./search.ts"

const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS

/**
 * Every report with the number of the ban it is of, counted per account. A login refused by a ban the bot already met
 * saves another report, so a report is of a new ban only when the bot played after the one before it. Comparing
 * last_played_at between reports wouldn't do: it can change once the log lines or runs it came from are deleted. The
 * minute allows for a run that was playing when it met the ban and closed just after.
 */
const reports = (kind: ReportKind, of?: SQL) => sql`(
    select *, sum(fresh::int) over (partition by account_id order by detected_at, id) as ban from (
        select id, account_id, owner_id, account_name, server_id, detected_at, banned_until, last_played_at,
            coalesce(last_played_at > lag(detected_at) over w + interval '1 minute', lag(detected_at) over w is null) as fresh
        from ban_reports where kind = ${kind} ${of ? sql`and ${of}` : sql``} window w as (partition by account_id order by detected_at, id)
    ) marked
)`

/**
 * Every ban, once. Its first report stands for them all, being nearest to the play. A run that ended as banned and
 * has no report, such as one from before reports were kept, is a ban of its own.
 */
const bans = (kind: ReportKind) => sql`(
    select distinct on (account_id, ban) id::text as key, id as report_id, account_id, owner_id, account_name, server_id, detected_at, banned_until, last_played_at,
        (count(*) over (partition by account_id, ban) - 1)::int as repeats
    from ${reports(kind)} numbered order by account_id, ban, detected_at, id
)`
const unreported = sql`(
    select 'run-' || bot_runs.id as key, null::uuid as report_id, account_id, a.owner_id, a.name as account_name, a.server_id, coalesce(ended_at, started_at) as detected_at,
        null::timestamptz as banned_until, null::timestamptz as last_played_at, 0 as repeats
    from bot_runs join game_accounts a on a.id = bot_runs.account_id where end_reason = 'banned' and not exists (select from ban_reports where run_id = bot_runs.id)
)`

type Found = {
    key: string; report_id: string | null; account_id: string; detected_at: string; banned_until: string | null; last_played_at: string | null; repeats: number
    account: string; account_removed: boolean; owner_id: string; owner: string; server_id: number; server_label: string
}
const date = (value: string | null) => value === null ? null : new Date(value)

/** A removed account keeps the name and server its report was saved with. */
const nameNow = sql`coalesce(${gameAccounts.name}, b.account_name)`
const serverNow = sql`coalesce(${gameAccounts.serverId}, b.server_id)`

/** All bans, or removed accounts, the filters match, newest first. There are few enough to page here rather than in SQL. */
async function matching(db: Pick<Db, "execute">, { kind, search, serverId, accountId, plugin, proxyId }: Omit<typeof BansInput._output, "limit" | "offset">) {
    const report = (condition: SQL) => sql`exists (select from ban_reports r where r.id = b.report_id and ${condition})`
    const where = and(
        search ? or(sql`${nameNow} ilike ${contains(search)}`, ilike(users.username, contains(search))) : undefined,
        serverId === undefined ? undefined : sql`${serverNow} = ${serverId}`,
        accountId ? sql`b.account_id = ${accountId}` : undefined,
        plugin ? report(sql`r.snapshot->'plugins' ? ${plugin}`) : undefined,
        proxyId ? report(sql`r.snapshot->'proxy'->>'id' = ${proxyId}`) : undefined,
    )
    const { rows } = await db.execute<Found>(sql`
        select b.*, ${nameNow} as account, ${gameAccounts.id} is null as account_removed, ${users.id} as owner_id, ${users.username} as owner, ${servers.id} as server_id, ${servers.label} as server_label
        from (select * from ${bans(kind)} reported ${kind === "banned" ? sql`union all select * from ${unreported} unreported` : sql``}) b
        left join ${gameAccounts} on ${gameAccounts.id} = b.account_id
        join ${users} on ${users.id} = b.owner_id
        join ${servers} on ${servers.id} = ${serverNow}
        ${where ? sql`where ${where}` : sql``}
        order by b.detected_at desc, b.key`)
    return rows
}

/** Attacks logged in the last hour of play, by the same rule as logActivity. */
export function attacksBefore(logs: { ts: string; parts: unknown }[], lastPlayedAt: Date | null, detectedAt: Date): BanAttacks | null {
    if (!lastPlayedAt)
        return null
    const to = lastPlayedAt.getTime(), from = to - HOUR_MS
    const attacks = logs.filter(({ ts, parts }) => Array.isArray(parts) && parts[4] === ATTACK_KEY && Date.parse(ts) > from && Date.parse(ts) <= to)
    // Lines go missing from the oldest, past the cap or the days they are kept.
    const reaches = logs.length > 0 && Date.parse(logs[0]!.ts) <= from
    const allKept = logs.length < LOG_RETENTION.perAccount && from >= detectedAt.getTime() - LOG_RETENTION.days * DAY_MS
    return { count: attacks.length, atLeast: !reaches && !allKept }
}

/** What the bans' plugins and proxies are, beside the accounts wanted running now. `forced` plugins run everywhere, so they say nothing. */
async function banShares(db: Db, found: Found[], details: Map<string, { plugins: string[]; proxy: { id: string; label: string } | null }>, forced: Set<string>): Promise<BanShares | null> {
    const groups: { login: string; start: number; plugins: Set<string>; proxies: Map<string, string> }[] = []
    // An account and its event twin are one game login, so a ban of one is a ban of both.
    for (const ban of found.filter(ban => ban.report_id).reverse()) {
        const at = Date.parse(ban.detected_at), login = `${ban.server_id}:${ban.account.toLowerCase()}`
        const { plugins, proxy } = details.get(ban.report_id!)!
        let group = groups.findLast(g => g.login === login && at - g.start <= DAY_MS)
        if (!group)
            groups.push(group = { login, start: at, plugins: new Set(), proxies: new Map() })
        for (const key of plugins)
            group.plugins.add(key)
        if (proxy)
            group.proxies.set(proxy.id, proxy.label)
    }
    if (groups.length < BAN_SHARE_MIN)
        return null
    const [enabled, { rows: running }] = await Promise.all([
        db.select({ key: pluginSettings.pluginKey, n: count() }).from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
            .where(and(eq(pluginSettings.enabled, true), eq(gameAccounts.desiredState, "running"))).groupBy(pluginSettings.pluginKey),
        // A twin goes through its main's proxy.
        db.execute<{ proxy_id: string | null }>(sql`
            select coalesce(a.proxy_id, main.proxy_id) as proxy_id from game_accounts a
            left join game_accounts main on a.external_event and not main.external_event and main.server_id = a.server_id and lower(main.name) = lower(a.name)
            where a.desired_state = 'running'`),
    ])
    const enabledOn = new Map(enabled.map(row => [row.key, row.n]))
    const labels = new Map(groups.flatMap(g => [...g.proxies]))
    const most = <T extends { bans: number }>(rows: T[]) => rows.sort((a, b) => b.bans - a.bans)
    return {
        bans: groups.length,
        running: running.length,
        plugins: most([...new Set(groups.flatMap(g => [...g.plugins]))].filter(key => !forced.has(key)).sort()
            .map(key => ({ key, bans: groups.filter(g => g.plugins.has(key)).length, running: enabledOn.get(key) ?? 0 }))),
        proxies: most([...labels].map(([id, label]) => ({
            id, label, bans: groups.filter(g => g.proxies.has(id)).length, running: running.filter(account => account.proxy_id === id).length,
        }))),
    }
}

export async function listBans(db: Db, { limit, offset, ...filters }: typeof BansInput._output): Promise<typeof BansPage._output> {
    const [found, catalog, { rows: seen }] = await Promise.all([
        matching(db, filters),
        db.select({ key: pluginCatalog.key }).from(pluginCatalog).where(or(eq(pluginCatalog.force, true), eq(pluginCatalog.hidden, true))),
        db.execute<{ key: string }>(sql`select distinct jsonb_object_keys(snapshot->'plugins') as key from ban_reports where kind = ${filters.kind} order by key`),
    ])
    const forced = new Set(catalog.map(entry => entry.key))
    const page = found.slice(offset, offset + limit)
    const ids = found.flatMap(ban => ban.report_id ?? [])
    const pageIds = page.flatMap(ban => ban.report_id ?? [])
    const [facts, logs] = await Promise.all([
        ids.length ? db.select({
            id: banReports.id, proxy: sql<{ id: string; label: string } | null>`nullif(${banReports.snapshot}->'proxy', 'null')`,
            plugins: sql<string[]>`array(select jsonb_object_keys(${banReports.snapshot}->'plugins'))`,
        }).from(banReports).where(inArray(banReports.id, ids)) : [],
        // Only what attacksBefore reads: the lines themselves are most of a report.
        pageIds.length ? db.select({
            id: banReports.id,
            logs: sql<{ ts: string; parts: unknown }[]>`(select coalesce(jsonb_agg(jsonb_build_object('ts', l.line->'ts', 'parts', l.line->'parts') order by l.n), '[]') from jsonb_array_elements(${banReports.snapshot}->'logs') with ordinality l(line, n))`,
        }).from(banReports).where(inArray(banReports.id, pageIds)) : [],
    ])
    const details = new Map(facts.map(row => [row.id, row]))
    const logsOf = new Map(logs.map(row => [row.id, row.logs]))
    return {
        items: page.map(ban => {
            const detail = ban.report_id ? details.get(ban.report_id) : undefined
            const detectedAt = new Date(ban.detected_at), lastPlayedAt = date(ban.last_played_at)
            return {
                key: ban.key, reportId: ban.report_id, accountId: ban.account_id, account: ban.account, accountRemoved: ban.account_removed, ownerId: ban.owner_id, owner: ban.owner, serverLabel: ban.server_label,
                detectedAt, bannedUntil: date(ban.banned_until), lastPlayedAt, repeats: ban.repeats,
                proxyLabel: detail?.proxy?.label ?? null,
                pluginCount: detail ? detail.plugins.filter(key => !forced.has(key)).length : null,
                attacks: detail ? attacksBefore(logsOf.get(detail.id) ?? [], lastPlayedAt, detectedAt) : null,
            }
        }),
        total: found.length,
        shares: filters.kind === "banned" ? await banShares(db, found, details, forced) : null,
        plugins: seen.map(row => row.key).filter(key => !forced.has(key)),
    }
}

export async function getBan(db: Db, id: string): Promise<BanReport> {
    const [row] = await db.select({ report: banReports, account: sql<string>`coalesce(${gameAccounts.name}, ${banReports.accountName})`, accountRemoved: sql<boolean>`${gameAccounts.id} is null`, ownerId: users.id, owner: users.username, serverLabel: servers.label }).from(banReports)
        .leftJoin(gameAccounts, eq(gameAccounts.id, banReports.accountId)).innerJoin(users, eq(users.id, banReports.ownerId))
        .innerJoin(servers, sql`${servers.id} = coalesce(${gameAccounts.serverId}, ${banReports.serverId})`)
        .where(eq(banReports.id, id))
    if (!row)
        throw fail("NOT_FOUND", "BAN_NOT_FOUND")
    const { runId: _run, accountName: _name, serverId: _server, ...report } = row.report
    const { kind, accountId, lastPlayedAt, detectedAt } = report
    const ofAccount = reports(kind, sql`account_id = ${accountId}`)
    const [{ rows: repeated }, edits] = await Promise.all([
        db.execute<{ at: string }>(sql`
            select later.detected_at as at from ${ofAccount} later join ${ofAccount} this on this.ban = later.ban
            where this.id = ${id} and later.detected_at > this.detected_at order by later.detected_at`),
        lastPlayedAt ? db.select({ at: auditLog.ts }).from(auditLog)
            .where(and(eq(auditLog.targetId, accountId), eq(auditLog.action, "account.update"), gt(auditLog.ts, lastPlayedAt), lte(auditLog.ts, detectedAt),
                // A new password or schedule leaves the settings shown as they were.
                sql`coalesce(${auditLog.meta}->'fields' ? 'plugins', true)`))
            .orderBy(desc(auditLog.ts)) : [],
    ])
    return {
        ...report, account: row.account, accountRemoved: row.accountRemoved, ownerId: row.ownerId, owner: row.owner, serverLabel: row.serverLabel,
        attacks: attacksBefore(report.snapshot.logs, lastPlayedAt, detectedAt),
        repeatedAt: repeated.map(r => new Date(r.at)), editedAt: edits.map(e => e.at),
    }
}

/** Saves the admin's note; an empty one clears it. Returns the account the ban is of. */
export async function setBanNote(db: Pick<Db, "update">, id: string, note: string) {
    const [report] = await db.update(banReports).set({ note: note || null }).where(eq(banReports.id, id)).returning({ accountId: banReports.accountId })
    if (!report)
        throw fail("NOT_FOUND", "BAN_NOT_FOUND")
    return report.accountId
}
