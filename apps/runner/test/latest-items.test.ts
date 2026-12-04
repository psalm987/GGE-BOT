import { eq } from "drizzle-orm"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import type { PluginCatalogEntry } from "@gge/contracts"
import { createDb, gameAccounts, gameItems, pluginSettings, servers, users, type Db } from "@gge/db"
import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { loadSpecs } from "../src/specs.ts"

const catalog: PluginCatalogEntry[] = [
    { key: "recruitTools", force: false, hidden: false, options: [
        { type: "Rows", key: "troopTargets", default: [], columns: [{ key: "castle", type: "castle" }, { key: "troop", type: "troop", source: "make" }, { key: "stock", type: "number", min: 1, max: 1000 }] },
    ] },
]
const registry: PluginRegistry = { catalog, filenames: new Map([["recruitTools", "plugins/recruitTools"]]) }
const item = (id: number, supersededBy: number | null) =>
    ({ id, kind: "troop", nameKey: "Spearman_name", name: "Spearman", names: {}, level: 3, blocked: { make: null, buy: "notSold" as const }, supersededBy })

let db: Db
let ownerId: string
beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
    await db.insert(gameItems).values([item(9001, 9003), item(9002, 9003), item(9003, null)]).onConflictDoNothing()
    const [owner] = await db.insert(users).values({ username: `owner-${Math.random().toString(36).slice(2)}`, passwordHash: "x", maxBots: 5 }).returning()
    ownerId = owner!.id
})
afterAll(async () => {
    await db.delete(users).where(eq(users.id, ownerId))
    await db.delete(gameItems).where(eq(gameItems.name, "Spearman"))
    await db.$pool.end()
})

test("a saved row naming an earlier version reaches the bot as the highest version, and rows that then name one castle's item become one", async () => {
    const [account] = await db.insert(gameAccounts).values({ ownerId, name: "latest", serverId: 26, passwordSealed: Buffer.from("sealed"), desiredState: "running" }).returning()
    const castle = { kingdom: 0, id: 1 }, outpost = { kingdom: 0, id: 2 }
    await db.insert(pluginSettings).values({ accountId: account!.id, pluginKey: "recruitTools", enabled: true, options: {
        troopTargets: [{ castle, troop: 9001, stock: 10 }, { castle: outpost, troop: 9003, stock: 20 }, { castle, troop: 77, stock: 30 }, { castle, troop: 9002, stock: 15 }],
    } })
    expect((await loadSpecs(db, registry)).specs.get(account!.id)!.plugins.recruitTools!.troopTargets).toEqual([
        { castle, troop: 9003, stock: 15 }, { castle: outpost, troop: 9003, stock: 20 }, { castle, troop: 77, stock: 30 },
    ])
})
