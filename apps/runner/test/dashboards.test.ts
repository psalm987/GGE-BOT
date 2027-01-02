import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { botLogs, createDb, gameAccounts, runnerWarnings, saveAccountReport, servers, users, type Db } from "@gge/db"

type Dashboard = {
    panels: { title: string; targets: { rawSql?: string }[] }[]
    annotations?: { list: { name: string; target?: { rawSql?: string } }[] }
}
const dashboard = (name: string): Dashboard =>
    JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "infra", "grafana", "dashboards", `${name}.json`), "utf8"))

let db: Db
beforeAll(() => { db = createDb(inject("databaseUrl")) })
afterAll(() => db.$pool.end())

/**
 * Runs `sql` over these runs alone: a temporary bot_runs comes first on the search path for this connection only,
 * and the transaction is rolled back. Times are hours before now; an `end` of null is a run still going.
 */
async function overRuns(runs: { account: string; start: number; end: number | null; reason?: string }[], sql: string) {
    const client = await db.$pool.connect()
    try {
        await client.query("begin")
        await client.query("create temporary table bot_runs (account_id text, started_at timestamptz, ended_at timestamptz, end_reason text) on commit drop")
        for (const run of runs)
            await client.query(
                "insert into bot_runs values ($1, now() - make_interval(secs => $2 * 3600), case when $3::float8 is null then null else now() - make_interval(secs => $3 * 3600) end, $4)",
                [run.account, run.start, run.end, run.reason ?? null])
        return (await client.query(sql)).rows
    } finally {
        await client.query("rollback")
        client.release()
    }
}

const uptimeSql = dashboard("fleet").panels.find(panel => panel.title == "Uptime while wanted, last 24 h")!.targets[0]!.rawSql!

test("uptime counts the gap after a deploy or a crash until the next start, and not a stop by the player", async () => {
    const rows = await overRuns([
        { account: "a", start: 20, end: 10, reason: "stopped" },
        { account: "a", start: 5, end: null },
        { account: "b", start: 12, end: 11, reason: "deploy" },
        { account: "b", start: 10, end: 2, reason: "crash" },
    ], uptimeSql)
    // Ran 10 + 5 + 1 + 8 = 24 h; lost 1 h after the deploy and 2 h after the crash.
    expect(Number(rows[0]["uptime %"])).toBe(88.9)
})

test("uptime is 100 when every gap is the player's own stop, and empty with no runs", async () => {
    expect(Number((await overRuns([{ account: "a", start: 30, end: 20, reason: "stopped" }, { account: "a", start: 8, end: null }], uptimeSql))[0]["uptime %"])).toBe(100)
    expect((await overRuns([], uptimeSql))[0]["uptime %"]).toBeNull()
})

test("each deploy is one marker, however many runs it ended", async () => {
    const deploys = dashboard("attacks").annotations!.list.find(annotation => annotation.name == "Deploys")!.target!.rawSql!
        .replace("$__timeFilter(ended_at)", "ended_at > now() - interval '1 day'")
    const rows = await overRuns([
        { account: "a", start: 3, end: 1, reason: "deploy" },
        { account: "b", start: 4, end: 1, reason: "deploy" },
        { account: "c", start: 4, end: 2, reason: "crash" },
    ], deploys)
    expect(rows.map(row => row.text)).toEqual(["2 bot run(s) ended by a deploy"])
})

const licencesSql = dashboard("players").panels.find(panel => panel.title == "Players' licences")!.targets[0]!.rawSql!

test("the players dashboard counts each player's licences by state, and leaves out ended and cancelled ones", async () => {
    const client = await db.$pool.connect()
    try {
        await client.query("begin")
        await client.query("create temporary table users (id int, username text) on commit drop")
        await client.query("create temporary table licences (holder_id int, used_by int, used_at timestamptz, starts_at timestamptz, ends_at timestamptz, revoked_at timestamptz) on commit drop")
        await client.query("insert into users values (1, 'alice'), (2, 'bob'), (3, 'carol')")
        await client.query(`insert into licences values
            (1, null, null, null, null, null),
            (1, null, null, null, null, now()),
            (1, 1, now(), now() - interval '1 day', now() + interval '27 days', null),
            (1, 1, now(), now() + interval '27 days', now() + interval '55 days', null),
            (1, 2, now(), null, null, null),
            (3, 3, now(), now() - interval '9 days', now() - interval '1 day', null)`)
        const { rows } = await client.query(licencesSql)
        expect(rows.map(row => [row.player, row.running, row.next, row.waiting, row.unused].map(String))).toEqual([["alice", "1", "1", "0", "1"], ["bob", "0", "0", "1", "0"]])
    } finally {
        await client.query("rollback")
        client.release()
    }
})

test("the log dashboard's panels run, and show an account's log, a removed account's and the runner's warnings", async () => {
    const name = `dash-${randomUUID()}`
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
    const [owner] = await db.insert(users).values({ username: name, passwordHash: "x" }).returning()
    const [account] = await db.insert(gameAccounts).values({ ownerId: owner!.id, name, serverId: 26, passwordSealed: Buffer.from("x") }).returning()
    await db.insert(botLogs).values({ accountId: account!.id, level: 2, message: "gate shut", plugin: "attack" })
    await db.insert(runnerWarnings).values({ level: "warn", message: name })
    await saveAccountReport(db, account!, { kind: "removed", reason: "ACCOUNT_REMOVED", bannedUntil: null, detectedAt: new Date(), humanize: {}, runnerVersion: "1" })
    const { rows: [report] } = await db.$pool.query("select id from ban_reports where account_id = $1", [account!.id])
    const rowsOf = async (title: string) => {
        const sql = dashboard("logs").panels.find(panel => panel.title == title)!.targets[0]!.rawSql!
            .replaceAll(/\$__timeGroupAlias\((\w+), [^)]*\)/g, `date_trunc('hour', $1) as "time"`).replaceAll(/\$__timeFilter\([\w.]+\)/g, "true")
            .replaceAll("$account", account!.id).replaceAll("$removed", report.id).replaceAll("$level", "'0','1','2','3'")
        return (await db.$pool.query(sql)).rows
    }
    try {
        expect(await rowsOf("Log of the chosen account")).toMatchObject([{ level: "error", plugin: "attack", message: "gate shut" }])
        expect(await rowsOf("Log of the chosen removed account")).toMatchObject([{ level: "error", plugin: "attack", message: "gate shut" }])
        expect((await rowsOf("Accounts removed in the last 14 days")).find(row => row.account === name)).toMatchObject({ lines: 1, owner: name })
        expect((await rowsOf("Log kept per account")).find(row => row.account === name)).toMatchObject({ lines: "1", errors: "1" })
        expect((await rowsOf("Runner warnings and errors")).map(row => row.message)).toContain(name)
        expect((await rowsOf("Runner warnings and errors per hour")).length).toBeGreaterThan(0)
    } finally {
        await db.delete(users).where(eq(users.id, owner!.id))
        await db.delete(runnerWarnings).where(eq(runnerWarnings.message, name))
    }
})
