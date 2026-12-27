import { afterAll, afterEach, beforeAll, expect, test } from "vitest"
import { eq } from "drizzle-orm"
import { userChannel } from "@gge/contracts"
import { auditLog, centrifugoOutbox, gameAccounts, pluginBlocks, pluginCatalog, pluginSettings } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
let player: Awaited<ReturnType<Api["player"]>>
let other: Awaited<ReturnType<Api["player"]>>
let ownerId: string, otherId: string
const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => e.data?.code ?? e.code)
const KEYS = ["refineryToolsmith", "recruitTools", "feast"]

beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
    player = await api.player("crafter")
    other = await api.player("bystander")
    ownerId = (await admin.api.users.list({ search: "crafter" })).items[0]!.id
    otherId = (await admin.api.users.list({ search: "bystander" })).items[0]!.id
    await api.db.delete(pluginCatalog)
    await api.db.insert(pluginCatalog).values([...KEYS.map(key => ({ key })), { key: "skips", force: true }, { key: "stock", hidden: true }])
})
afterEach(async () => { await api.db.delete(gameAccounts); await api.db.delete(pluginBlocks); await api.db.delete(auditLog); await api.db.delete(centrifugoOutbox) })
afterAll(() => api.close())

async function account(owner: string, name: string, plugins: Record<string, boolean>, desiredState: "running" | "stopped" = "running") {
    const [row] = await api.db.insert(gameAccounts).values({ ownerId: owner, name, serverId: 26, passwordSealed: Buffer.from("x"), desiredState }).returning()
    await api.db.insert(pluginSettings).values(Object.entries(plugins).map(([pluginKey, enabled]) => ({ accountId: row!.id, pluginKey, enabled })))
}
const entry = async (key: string) => (await admin.api.plugins.list()).find(p => p.key === key)

test("the list counts the accounts with a plugin on and the running ones a block would log in again", async () => {
    await account(ownerId, "both", { refineryToolsmith: true, recruitTools: true })
    await account(ownerId, "tools", { recruitTools: true, refineryToolsmith: false })
    await account(ownerId, "stopped", { refineryToolsmith: true }, "stopped")

    expect(await entry("refineryToolsmith")).toEqual({ key: "refineryToolsmith", category: null, blockable: true, inCatalog: true, enabled: 2, running: 2, alsoStops: ["recruitTools"], block: null })
    expect(await entry("skips")).toMatchObject({ blockable: false })
    expect(await entry("stock")).toMatchObject({ blockable: false })
})

test("a block shows its reason to the players who have the plugin on, also through the plugin that runs it", async () => {
    await account(ownerId, "tools", { recruitTools: true })
    await account(otherId, "none", { feast: true, recruitTools: false })
    await admin.api.plugins.block({ key: "refineryToolsmith", reason: " Being fixed " })

    expect(await entry("refineryToolsmith")).toMatchObject({ block: { reason: "Being fixed", by: "boss" } })
    expect((await player.api.alerts.list()).blockedPlugins).toEqual([{ key: "recruitTools", reason: "Being fixed" }])
    expect((await other.api.alerts.list()).blockedPlugins).toEqual([])
    const catalog = await other.api.plugins.catalog()
    expect(catalog.filter(e => e.blocked).map(e => [e.key, e.blocked!.reason])).toEqual([["recruitTools", "Being fixed"], ["refineryToolsmith", "Being fixed"]])
    const told = (await api.db.select().from(centrifugoOutbox)).map(row => row.payload as { channel?: string; data?: { kind?: string } }).filter(p => p.data?.kind === "alerts")
    expect(told.map(p => p.channel)).toEqual([userChannel(ownerId)])

    await admin.api.plugins.block({ key: "refineryToolsmith", reason: "Fixed tomorrow" })
    expect(await entry("refineryToolsmith")).toMatchObject({ block: { reason: "Fixed tomorrow" } })
    await admin.api.plugins.unblock({ key: "refineryToolsmith" })
    await admin.api.plugins.unblock({ key: "refineryToolsmith" })
    expect((await player.api.alerts.list()).blockedPlugins).toEqual([])
    expect((await api.db.select().from(auditLog).where(eq(auditLog.targetType, "plugin")).orderBy(auditLog.id)).map(row => row.action)).toEqual(["admin.plugin.block", "admin.plugin.block", "admin.plugin.unblock"])
})

test("a plugin that others need, an unknown one and an empty reason are refused, and so is a player", async () => {
    for (const key of ["skips", "stock", "nothing"])
        expect(await codeOf(admin.api.plugins.block({ key, reason: "x" }))).toBe("PLUGIN_NOT_BLOCKABLE")
    expect(await codeOf(admin.api.plugins.block({ key: "feast", reason: "  " }))).toBe("BAD_REQUEST")
    const asAdminApp = api.admin()
    for (const [k, v] of player.jar) asAdminApp.jar.set(k, v)
    expect(await codeOf(asAdminApp.api.plugins.list())).toBe("SIGN_IN_REQUIRED")
    expect(await codeOf(asAdminApp.api.plugins.block({ key: "feast", reason: "x" }))).toBe("SIGN_IN_REQUIRED")
    expect(await codeOf(asAdminApp.api.plugins.unblock({ key: "feast" }))).toBe("SIGN_IN_REQUIRED")
})

test("a block whose plugin left the catalog is still listed and can be removed", async () => {
    await api.db.insert(pluginBlocks).values({ pluginKey: "gone", reason: "Old" })
    expect(await entry("gone")).toMatchObject({ inCatalog: false, blockable: false, block: { reason: "Old", by: null } })
    await admin.api.plugins.unblock({ key: "gone" })
    expect(await entry("gone")).toBeUndefined()
})
