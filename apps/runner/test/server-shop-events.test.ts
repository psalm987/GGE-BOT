import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { botStatus, createDb, gameAccounts, readSharedShopList, saveShopListed, servers, serverShopEvents, users, type Db } from "@gge/db"

const BLACKSMITH = 116
let db: Db

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values([
        { id: 61, label: "Shared 1", wsHost: "s1.test", zone: "EmpireEx_61" },
        { id: 62, label: "Shared 2", wsHost: "s2.test", zone: "EmpireEx_62" },
    ]).onConflictDoNothing()
})
afterAll(() => db.$pool.end())

async function accountOn(serverId: number, report?: unknown) {
    const [owner] = await db.insert(users).values({ username: `shared-${randomUUID()}`, passwordHash: "x" }).returning()
    const [account] = await db.insert(gameAccounts).values({ ownerId: owner!.id, name: `acc-${randomUUID()}`, serverId, passwordSealed: Buffer.from("x") }).returning()
    if (report !== undefined)
        await db.insert(botStatus).values({ accountId: account!.id, resources: report })
    return account!.id
}

test("an account reads its own server's newest list of a shop event with its own last report, and never another server's", async () => {
    const report = { playerLevel: 70, resources: { goldToken: 5 } }
    const reader = await accountOn(61, report)
    await saveShopListed(db, 61, { eventId: BLACKSMITH, endsAt: Date.parse("2031-01-01T00:00:00Z"), entry: { PIDS: [3021] } })
    await saveShopListed(db, 61, { eventId: BLACKSMITH, endsAt: Date.parse("2031-01-02T00:00:00Z"), entry: { PIDS: [3021, 3572] } })
    await saveShopListed(db, 62, { eventId: BLACKSMITH, endsAt: Date.parse("2031-01-03T00:00:00Z"), entry: { PIDS: [9] } })

    const shared = await readSharedShopList(db, reader, BLACKSMITH)
    expect(shared).toMatchObject({ report, listed: { entry: { PIDS: [3021, 3572] }, endsAt: new Date("2031-01-02T00:00:00Z") } })
    expect(shared?.listed?.seenAt).toBeInstanceOf(Date)
    expect(await db.select().from(serverShopEvents).where(eq(serverShopEvents.serverId, 61)), "one row per server and event").toHaveLength(1)
})

test("an event no bot on the server listed, or an account with no report, reads as nothing listed", async () => {
    const reader = await accountOn(62)
    expect(await readSharedShopList(db, reader, 27)).toEqual({ report: null })
    expect(await readSharedShopList(db, randomUUID(), BLACKSMITH), "an account that doesn't exist").toBeUndefined()
})

test("an older list never replaces a newer one", async () => {
    await saveShopListed(db, 62, { eventId: 94, endsAt: Date.parse("2031-02-01T00:00:00Z"), entry: { PIDS: [1] } })
    await db.update(serverShopEvents).set({ seenAt: new Date(Date.now() + 3600_000) }).where(eq(serverShopEvents.eventId, 94))
    await saveShopListed(db, 62, { eventId: 94, endsAt: Date.parse("2031-02-02T00:00:00Z"), entry: { PIDS: [2] } })
    expect((await readSharedShopList(db, await accountOn(62), 94))?.listed?.entry).toEqual({ PIDS: [1] })
})
