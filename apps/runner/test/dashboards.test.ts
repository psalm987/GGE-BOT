import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { createDb, type Db } from "@gge/db"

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
