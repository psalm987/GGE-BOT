import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest"
import { sql } from "drizzle-orm"
import { createDb, migrationsFolder, type Db } from "@gge/db"

const MIGRATION = "0040_shared_presets"
const statementsOf = (tag: string) => readFileSync(`${migrationsFolder}/${tag}.sql`, "utf8").split("--> statement-breakpoint").filter(s => s.trim())
const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")) as { entries: { tag: string }[] }
const before = journal.entries.map(e => e.tag).filter(tag => tag < MIGRATION)

let admin: Db
let db: Db
const run = async (tag: string) => { for (const statement of statementsOf(tag)) await db.execute(sql.raw(statement)) }
const one = async <T>(query: ReturnType<typeof sql>) => (await db.execute(query)).rows[0] as T

async function addUser(username: string) {
    return (await one<{ id: string }>(sql`insert into users (username, email, password_hash) values (${username}, ${`${username}@example.test`}, 'x') returning id`)).id
}
async function addAccount(ownerId: string, name: string) {
    return (await one<{ id: string }>(sql`insert into game_accounts (owner_id, name, server_id, password_sealed) values (${ownerId}, ${name}, 26, decode('00', 'hex')) returning id`)).id
}
async function addPreset(accountId: string, name: string, minute: number) {
    return (await one<{ id: string }>(sql`insert into virtual_presets (account_id, name, waves, created_at)
        values (${accountId}, ${name}, ${JSON.stringify({ kind: "manual", tag: name })}::jsonb, ${new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()}::timestamptz) returning id`)).id
}
const presets = async () => Object.fromEntries((await db.execute(sql`select id, owner_id, name, waves from virtual_presets`)).rows
    .map(r => [r.id as string, { owner: r.owner_id, name: r.name, waves: r.waves }]))

beforeAll(async () => {
    const url = inject("databaseUrl")
    admin = createDb(url)
    await admin.execute(sql`drop database if exists shared_presets`)
    await admin.execute(sql`create database shared_presets`)
    db = createDb(url.replace(/\/[^/]*$/, "/shared_presets"))
})
afterAll(async () => {
    await db.$pool.end()
    await admin.execute(sql`drop database if exists shared_presets`)
    await admin.$pool.end()
})

describe("migration 0040 gives each virtual preset to its account's player", () => {
    test("presets on two accounts move to their player with ids kept, a clashing name takes its account's name, and another player's presets stay theirs", async () => {
        for (const tag of before) await run(tag)
        await db.execute(sql`insert into servers (id, label, ws_host, zone) values (26, 'India 1', 'in1.test', 'EmpireEx_26') on conflict do nothing`)
        const ada = await addUser("ada")
        const bea = await addUser("bea")
        const ironhold = await addAccount(ada, "Ironhold")
        const ravenmoor = await addAccount(ada, "Ravenmoor")
        const theirs = await addAccount(bea, "Thornwall")
        const wall = await addPreset(ironhold, "Wall", 1)
        const gate = await addPreset(ironhold, "Gate", 2)
        const wallTwo = await addPreset(ravenmoor, "WALL", 3)
        const tower = await addPreset(ravenmoor, "Tower", 4)
        const beasWall = await addPreset(theirs, "Wall", 5)
        await db.execute(sql`insert into plugin_settings (account_id, plugin_key, enabled, options)
            values (${ravenmoor}, 'raid', true, ${JSON.stringify({ waves: { kind: "virtual", presetId: wallTwo } })}::jsonb)`)

        await run(MIGRATION)
        await run(MIGRATION)

        expect(await presets()).toEqual({
            [wall]: { owner: ada, name: "Wall", waves: { kind: "manual", tag: "Wall" } },
            [gate]: { owner: ada, name: "Gate", waves: { kind: "manual", tag: "Gate" } },
            [wallTwo]: { owner: ada, name: "WALL (Ravenmoor)", waves: { kind: "manual", tag: "WALL" } },
            [tower]: { owner: ada, name: "Tower", waves: { kind: "manual", tag: "Tower" } },
            [beasWall]: { owner: bea, name: "Wall", waves: { kind: "manual", tag: "Wall" } },
        })
        expect((await one<{ options: unknown }>(sql`select options from plugin_settings where account_id = ${ravenmoor}`)).options)
            .toEqual({ waves: { kind: "virtual", presetId: wallTwo } })

        await expect(db.execute(sql`insert into virtual_presets (owner_id, name, waves) values (${ada}, 'gate', '{}'::jsonb)`)).rejects.toMatchObject({ cause: { constraint: "virtual_presets_owner_name" } })
        await db.execute(sql`delete from game_accounts where id = ${ironhold}`)
        expect(Object.keys(await presets())).toHaveLength(5)
        await db.execute(sql`delete from users where id = ${bea}`)
        expect(Object.keys(await presets()).sort()).toEqual([wall, gate, wallTwo, tower].sort())
    })
})
