import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import { and, eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from "vitest"
import type { PluginCatalogEntry } from "@gge/contracts"
import { generateSealKeyPair, openSealed, sealFor } from "@gge/crypto"
import { botStatus, createDb, gameAccounts, pluginBlocks, pluginSettings, servers, users, type Db } from "@gge/db"
import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { loadSpecs } from "../src/specs.ts"
import { createStore } from "../src/store.ts"
import { Supervisor } from "../src/supervisor.ts"

const fakeBot = fileURLToPath(new URL("./fixtures/fake-bot.mjs", import.meta.url))
const keys = generateSealKeyPair()
const plugin = (key: string, more: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({ key, force: false, hidden: false, options: [], ...more })
const catalog = [plugin("skips", { force: true }), plugin("refineryToolsmith"), plugin("recruitTools"), plugin("feast"), ...[1, 2].map(n => plugin(`attack${n}`, { category: "attack" }))]
const registry: PluginRegistry = { catalog, filenames: new Map(catalog.map(e => [e.key, `plugins/${e.key}`])) }

let db: Db
let ownerId: string
let supervisor: Supervisor
let spawned: Record<string, unknown>[]
let store: ReturnType<typeof createStore>

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
})
afterAll(() => db.$pool.end())
beforeEach(async () => {
    const [owner] = await db.insert(users).values({ username: `blocks-${Math.random().toString(36).slice(2)}`, passwordHash: "x", maxBots: 50, attackPluginCap: "4" }).returning()
    ownerId = owner!.id
    store = createStore(db, { flushMs: 20 })
    spawned = []
    supervisor = new Supervisor({
        spawn: workerData => { spawned.push(workerData); return new Worker(fakeBot, { workerData }) },
        store, openSealed: sealed => openSealed(keys.privateKey, sealed), renderLog: String, ggeConfig: {}, startGapMs: 10, maxAccounts: 10,
        logger: { warn() {}, error() {} }, waits: { loginGapMs: 1 },
    })
})
afterEach(async () => {
    await supervisor.stopAll("deploy")
    await store.flush()
    await db.delete(pluginBlocks)
    await db.delete(users).where(eq(users.id, ownerId))
})

async function account(name: string, plugins: string[], externalEvent = false) {
    const [row] = await db.insert(gameAccounts).values({ ownerId, name, externalEvent, serverId: 26, passwordSealed: sealFor(keys.publicKey, `pw-${name}`), desiredState: "running" }).returning()
    if (plugins.length)
        await db.insert(pluginSettings).values(plugins.map(pluginKey => ({ accountId: row!.id, pluginKey, enabled: true, options: {} })))
    return row!.id
}
const block = (pluginKey: string) => db.insert(pluginBlocks).values({ pluginKey, reason: "Too many refusals" })
const reconcile = async () => supervisor.reconcile(await loadSpecs(db, registry))
const settle = (ms = 300) => new Promise(r => setTimeout(r, ms))
const status = async (id: string) => (await db.select().from(botStatus).where(eq(botStatus.accountId, id)))[0]
/** Its worker is gone and a timer holds the next login. The status text isn't checked: its writes can land out of order. */
const waiting = (id: string, logins = 1) => spawned.length === logins && !supervisor.bots.get(id)?.worker && !!supervisor.bots.get(id)?.retryTimer
async function until(check: () => Promise<unknown> | unknown) {
    await expect.poll(async () => Boolean(await check()), { timeout: 5000, interval: 20 }).toBe(true)
}

test("a blocked plugin is left out, with any plugin that runs its work, and the player's settings stay", async () => {
    const id = await account("ok-specs", ["refineryToolsmith", "recruitTools", "feast"])
    const before = (await loadSpecs(db, registry)).specs.get(id)!
    await block("refineryToolsmith")
    const after = (await loadSpecs(db, registry)).specs.get(id)!

    expect(Object.keys(before.plugins).sort()).toEqual(["feast", "recruitTools", "refineryToolsmith", "skips"])
    expect(Object.keys(after.plugins).sort()).toEqual(["feast", "skips"])
    expect([after.playerKey, after.restartKey]).toEqual([before.playerKey, before.restartKey])
    expect(await db.select().from(pluginSettings).where(eq(pluginSettings.accountId, id))).toMatchObject([1, 2, 3].map(() => ({ enabled: true })))
    await db.delete(pluginBlocks)
    expect((await loadSpecs(db, registry)).specs.get(id)!.plugins).toEqual(before.plugins)
})

test("a blocked attack plugin still counts toward the cap", async () => {
    const capped = { ...registry, catalog: [...catalog, ...[3, 4, 5].map(n => plugin(`attack${n}`, { category: "attack" }))] }
    const id = await account("ok-cap", [1, 2, 3, 4, 5].map(n => `attack${n}`))
    await block("attack1")
    expect((await loadSpecs(db, capped)).specs.get(id)!.refusal).toBeDefined()
})

test("a block restarts a running bot without the plugin, and lifting it brings the plugin back", async () => {
    const id = await account("ok-running", ["feast"])
    await reconcile()
    await until(async () => (await status(id))?.actualState === "running")
    await block("feast")
    await reconcile()
    await until(() => spawned.length === 2)
    expect(spawned[1]!.plugins).not.toHaveProperty("feast")
    await until(async () => (await status(id))?.actualState === "running")
    await db.delete(pluginBlocks)
    await reconcile()
    await until(() => spawned.length === 3)
    expect(spawned[2]!.plugins).toHaveProperty("feast")
})

test("a block and its removal don't log a bot in over a player on another device; the player's own change does", async () => {
    const id = await account("kicked-held", ["feast"])
    await reconcile()
    await until(() => waiting(id))
    await block("feast")
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(1)
    expect(waiting(id)).toBe(true)
    await db.delete(pluginBlocks)
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(1)

    await db.update(pluginSettings).set({ enabled: false }).where(eq(pluginSettings.accountId, id))
    await reconcile()
    await until(() => spawned.length === 2)
})

test("a change to a blocked plugin restarts nothing, so the wait for the player outlives it", async () => {
    const id = await account("kicked-blocked-change", ["feast", "recruitTools"])
    await reconcile()
    await until(() => waiting(id))
    await block("feast")
    await reconcile()
    await db.update(pluginSettings).set({ enabled: false }).where(and(eq(pluginSettings.accountId, id), eq(pluginSettings.pluginKey, "feast")))
    await reconcile()
    await block("recruitTools")
    await reconcile()
    await settle()
    expect(waiting(id)).toBe(true)
})

test("an event twin's block doesn't log its main account in over a player on another device", async () => {
    await account("mainkicked-twin", ["feast"], true)
    await reconcile()
    await until(() => supervisor.running === 1 && spawned.length === 2)
    const main = await account("mainkicked-twin", ["recruitTools"])
    await reconcile()
    await until(() => waiting(main, 3))

    await block("feast")
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(3)
})

test("a block that lands after the kick but before the worker has exited still waits", async () => {
    const id = await account("kickedslow-x", ["feast"])
    await reconcile()
    await until(() => supervisor.bots.get(id)?.failure)
    await block("feast")
    await reconcile()
    await until(() => waiting(id))
    await settle()
    expect(spawned).toHaveLength(1)
})

test("a block that lands while a bot is logging in still reaches it", async () => {
    const holdLogin = store.holdLogin.bind(store)
    let saving = 0
    store.holdLogin = async (...args) => { saving++; await settle(); return holdLogin(...args) }
    const id = await account("ok-logging-in", ["feast"])
    await reconcile()
    await until(() => saving === 1)
    await block("feast")
    await reconcile()
    await until(async () => (await status(id))?.actualState === "running")
    expect(spawned.at(-1)!.plugins).not.toHaveProperty("feast")
})

test("a player's Stop and Start ends the wait", async () => {
    const id = await account("kicked-stopped", ["feast"])
    await reconcile()
    await until(() => waiting(id))
    await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
    await reconcile()
    await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
    await reconcile()
    await until(() => spawned.length === 2)
})
