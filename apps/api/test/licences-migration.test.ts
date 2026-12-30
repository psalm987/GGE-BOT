import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { sql } from "drizzle-orm"
import { gameSignIns, licences, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

const MIGRATION = readFileSync(new URL("../../../packages/db/drizzle/0052_licences.sql", import.meta.url), "utf8")
const DAY_MS = 86_400_000

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())
beforeEach(() => api.db.execute(sql`truncate users restart identity cascade`))

// The old rows are written in SQL: this file outlives their tables in schema.ts.
const run = async <T>(query: ReturnType<typeof sql>) => (await api.db.execute(query)).rows as T[]

async function newUser(username: string) {
    const [user] = await api.db.insert(users).values({ username, email: `${username}@example.test`, passwordHash: "x" }).returning({ id: users.id })
    return user!.id
}

const period = (userId: string, source: string, from: string, to: string) =>
    run(sql`insert into plan_periods (user_id, plan_id, source, starts_at, ends_at) values (${userId}, 'basic', ${source}, now() + ${from}::interval, now() + ${to}::interval)`)

async function convert() {
    const converting = MIGRATION.slice(MIGRATION.indexOf("-- convert:"))
    for (const statement of converting.split("--> statement-breakpoint"))
        await api.db.execute(sql.raw(statement))
    return api.db.select().from(licences)
}

describe("migration 0052 turns old plans into licences", () => {
    test("time left across two periods becomes one unused licence, in whole days rounded up", async () => {
        const id = await newUser("payer")
        await period(id, "admin", "-10 days", "36 hours")
        await period(id, "admin", "36 hours", "84 hours")

        const rows = await convert()
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({ holderId: id, source: "admin", days: 4, usedAt: null, startsAt: null, code: null, note: "Time left on the old plan" })
    })

    test("a finished period leaves nothing", async () => {
        await period(await newUser("lapsed"), "admin", "-40 days", "-12 days")
        expect(await convert()).toEqual([])
    })

    test("an old trial becomes a used, ended one that no message follows, and blocks a second", async () => {
        const id = await newUser("tried")
        await period(id, "trial", "-14 days", "-7 days")

        const [trial, ...rest] = await convert()
        expect(rest).toEqual([])
        expect(trial).toMatchObject({ holderId: id, usedBy: id, source: "trial", days: 7, accountHash: null })
        expect(trial!.endsAt!.getTime()).toBeLessThan(Date.now())
        expect(trial!.endedNoticeAt).not.toBeNull()
        await expect(api.db.insert(licences).values({ holderId: id, source: "trial", days: 7 })).rejects.toThrow()
    })

    test("a running trial ends, and the days it had left become a licence", async () => {
        const id = await newUser("trying")
        await period(id, "trial", "-3 days", "4 days")

        const rows = await convert()
        expect(rows.map(r => [r.source, r.days]).sort()).toEqual([["admin", 4], ["trial", 7]])
        expect(rows.find(r => r.source === "trial")!.endsAt!.getTime()).toBeLessThanOrEqual(Date.now())
    })

    test("codes keep working once: unredeemed ones are the buyer's, redeemed and revoked ones are cancelled", async () => {
        const buyer = await newUser("buyer")
        const [purchase] = await run<{ id: string }>(sql`insert into purchases (buyer_id, seats, days, points, provider, status) values (${buyer}, 3, 28, 3, 'manual', 'paid') returning id`)
        const code = (value: string, redeemed: string | null, revoked: string | null) =>
            run(sql`insert into license_codes (purchase_id, plan_id, days, code, redeemed_at, revoked_at) values (${purchase!.id}, 'basic', 28, ${value}, ${redeemed}::timestamptz, ${revoked}::timestamptz)`)
        await code("GGE-FREE", null, null)
        await code("GGE-USED", "2026-12-01Z", null)
        await code("GGE-GONE", null, "2026-12-02Z")

        const rows = new Map((await convert()).map(r => [r.code, r]))
        const kept = { holderId: buyer, source: "purchase", purchaseId: purchase!.id, days: 28, usedAt: null }
        expect(rows.get("GGE-FREE")).toMatchObject({ ...kept, codeUsedAt: null, revokedAt: null })
        expect(rows.get("GGE-USED")).toMatchObject({ ...kept, codeUsedAt: new Date("2026-12-01"), revokedAt: new Date("2026-12-01") })
        expect(rows.get("GGE-GONE")).toMatchObject({ ...kept, codeUsedAt: null, revokedAt: new Date("2026-12-02") })
    })

    test("remembers the first sign-in to each game login, and not a run that never got in", async () => {
        const owner = await newUser("owner")
        const account = async (name: string) => (await run<{ id: string }>(sql`insert into game_accounts (owner_id, name, server_id, password_sealed) values (${owner}, ${name}, 26, '\\x00') returning id`))[0]!.id
        const knight = await account("KNIGHT Ünal")
        const never = await account("Never")
        await run(sql`insert into bot_runs (account_id, logged_in_at) values (${knight}, '2026-11-02Z'), (${knight}, '2026-11-01Z'), (${never}, null)`)

        await convert()
        expect(await api.db.select().from(gameSignIns)).toEqual([
            { userId: owner, accountHash: createHash("sha256").update("26:knight ünal").digest("hex"), firstAt: new Date("2026-11-01") },
        ])
    })
})

test("deleting a player cancels their waiting licence and forgets which game accounts they used", async () => {
    const [buyer, player] = [await newUser("giver"), await newUser("taker")]
    const used = { holderId: player, source: "admin" as const, days: 28, usedBy: player, usedAt: new Date() }
    await api.db.insert(licences).values([
        { ...used, note: "waiting", accountHash: "a" },
        { ...used, note: "running", accountHash: "b", startsAt: new Date(Date.now() - DAY_MS), endsAt: new Date(Date.now() + DAY_MS) },
        { holderId: buyer, source: "admin", days: 28, note: "other" },
    ])
    await run(sql`delete from users where id = ${player}`)

    const rows = new Map((await api.db.select().from(licences)).map(r => [r.note, r]))
    expect(rows.get("waiting")).toMatchObject({ usedBy: null, accountHash: null, revokedAt: expect.any(Date) })
    expect(rows.get("running")).toMatchObject({ usedBy: null, accountHash: null, revokedAt: null })
    expect(rows.get("other")).toMatchObject({ holderId: buyer, revokedAt: null })
})
