import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest"
import { sql } from "drizzle-orm"
import { createDb, migrationsFolder, type Db } from "@gge/db"

const MIGRATION = "0039_attack_cap_8"
const statementsOf = (tag: string) => readFileSync(`${migrationsFolder}/${tag}.sql`, "utf8").split("--> statement-breakpoint").filter(s => s.trim())
const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")) as { entries: { tag: string }[] }
const before = journal.entries.map(e => e.tag).filter(tag => tag < MIGRATION)

let admin: Db
let db: Db
const run = async (tag: string) => { for (const statement of statementsOf(tag)) await db.execute(sql.raw(statement)) }
const capsOf = async () => ({
    users: Object.fromEntries((await db.execute(sql`select username, attack_plugin_cap::text as cap from users order by username`)).rows.map(r => [r.username, r.cap])),
    settings: (await db.execute(sql`select attack_plugin_cap::text as cap from app_settings`)).rows.map(r => r.cap),
})

beforeAll(async () => {
    const url = inject("databaseUrl")
    admin = createDb(url)
    await admin.execute(sql`drop database if exists attack_cap_8`)
    await admin.execute(sql`create database attack_cap_8`)
    db = createDb(url.replace(/\/[^/]*$/, "/attack_cap_8"))
})
afterAll(async () => {
    await db.$pool.end()
    await admin.execute(sql`drop database if exists attack_cap_8`)
    await admin.$pool.end()
})

describe("migration 0039 moves attack plugin caps of 4 and 6 to 8", () => {
    test("rewrites saved caps, leaves unlimited and unset alone, and defaults new settings to 8", async () => {
        for (const tag of before) await run(tag)
        for (const [name, cap] of [["four", "4"], ["six", "6"], ["unlimited", "none"], ["unset", null]] as const)
            await db.execute(sql`insert into users (username, email, password_hash, attack_plugin_cap) values (${name}, ${`${name}@example.test`}, 'x', ${cap}::attack_plugin_cap)`)
        await db.execute(sql`update app_settings set attack_plugin_cap = '6'`)
        expect(await capsOf()).toEqual({ users: { four: "4", six: "6", unlimited: "none", unset: null }, settings: ["6"] })

        await run(MIGRATION)
        await run(MIGRATION)

        expect(await capsOf()).toEqual({ users: { four: "8", six: "8", unlimited: "none", unset: null }, settings: ["8"] })
        expect((await db.execute(sql`select enum_range(null::attack_plugin_cap)::text as labels`)).rows[0]!.labels).toBe("{4,8,none}")
        await db.execute(sql`delete from app_settings`)
        await db.execute(sql`insert into app_settings (id) values (1)`)
        expect((await capsOf()).settings).toEqual(["8"])
    })
})
