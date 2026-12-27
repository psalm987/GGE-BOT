import { and, asc, eq, inArray, sql } from "drizzle-orm"
import { gameAccounts, pluginBlocks, pluginCatalog, pluginSettings, publishMany, users, type Db } from "@gge/db"
import { RUNS_INSIDE, blocksInForce, userChannel, type AdminPlugin, type BlockPlugin, type PluginCatalogEntry, type UserEvent } from "@gge/contracts"
import { fail } from "../errors.ts"
import { loadCatalog } from "./accounts.ts"
import { audit } from "./audit.ts"

type Reader = Pick<Db, "select" | "selectDistinct">

export async function listPlugins(db: Reader): Promise<AdminPlugin[]> {
    const [catalog, blocks, on] = await Promise.all([
        db.select({ key: pluginCatalog.key, category: pluginCatalog.category, force: pluginCatalog.force, hidden: pluginCatalog.hidden }).from(pluginCatalog).orderBy(asc(pluginCatalog.key)),
        db.select({ key: pluginBlocks.pluginKey, reason: pluginBlocks.reason, since: pluginBlocks.createdAt, by: users.username })
            .from(pluginBlocks).leftJoin(users, eq(users.id, pluginBlocks.createdBy)).orderBy(asc(pluginBlocks.pluginKey)),
        db.select({ key: pluginSettings.pluginKey, accountId: pluginSettings.accountId, wanted: sql<boolean>`${gameAccounts.desiredState} = 'running'` })
            .from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId)).where(eq(pluginSettings.enabled, true)),
    ])
    const blockOf = new Map(blocks.map(({ key, ...block }) => [key, block]))
    const known = new Set(catalog.map(entry => entry.key))
    const entries = [...catalog, ...blocks.filter(b => !known.has(b.key)).map(b => ({ key: b.key, category: null, force: false, hidden: false }))]
    return entries.map(({ key, category, force, hidden }) => {
        const alsoStops = RUNS_INSIDE[key] ?? []
        const stopped = new Set([key, ...alsoStops])
        return {
            key, category: category === "attack" ? "attack" : null, inCatalog: known.has(key), blockable: known.has(key) && !force && !hidden,
            enabled: on.filter(row => row.key === key).length,
            running: new Set(on.filter(row => row.wanted && stopped.has(row.key)).map(row => row.accountId)).size,
            alsoStops, block: blockOf.get(key) ?? null,
        }
    })
}

/** Tells the players who have the plugin, or one it stops, on for any account. */
async function tellPlayers(tx: Pick<Db, "selectDistinct" | "insert">, key: string) {
    const owners = await tx.selectDistinct({ id: gameAccounts.ownerId }).from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
        .where(and(eq(pluginSettings.enabled, true), inArray(pluginSettings.pluginKey, [key, ...RUNS_INSIDE[key] ?? []])))
    await publishMany(tx, owners.map(({ id }) => ({ channel: userChannel(id), data: { v: 1, kind: "alerts" } satisfies UserEvent })))
}

export async function blockPlugin(db: Db, actorId: string, { key, reason }: typeof BlockPlugin._output) {
    await db.transaction(async tx => {
        const [entry] = await tx.select({ force: pluginCatalog.force, hidden: pluginCatalog.hidden }).from(pluginCatalog).where(eq(pluginCatalog.key, key))
        if (!entry || entry.force || entry.hidden)
            throw fail("BAD_REQUEST", "PLUGIN_NOT_BLOCKABLE")
        await tx.insert(pluginBlocks).values({ pluginKey: key, reason, createdBy: actorId }).onConflictDoUpdate({ target: pluginBlocks.pluginKey, set: { reason } })
        await audit(tx, { actorId, action: "admin.plugin.block", targetType: "plugin", targetId: key, meta: { reason } })
        await tellPlayers(tx, key)
    })
}

export async function unblockPlugin(db: Db, actorId: string, key: string) {
    await db.transaction(async tx => {
        const [removed] = await tx.delete(pluginBlocks).where(eq(pluginBlocks.pluginKey, key)).returning({ reason: pluginBlocks.reason })
        if (!removed)
            return
        await audit(tx, { actorId, action: "admin.plugin.unblock", targetType: "plugin", targetId: key, meta: removed })
        await tellPlayers(tx, key)
    })
}

/** The catalog as players see it, with the reason beside each plugin an admin turned off. */
export async function playerCatalog(db: Db): Promise<PluginCatalogEntry[]> {
    const [catalog, blocks] = await Promise.all([loadCatalog(db), db.select().from(pluginBlocks)])
    const blocked = blocksInForce(blocks)
    return catalog.filter(entry => !entry.hidden).map(entry => blocked.has(entry.key) ? { ...entry, blocked: blocked.get(entry.key) } : entry)
}

/** The blocked plugins this player has on for any account. */
export async function blockedPluginsOf(db: Reader, userId: string) {
    const blocked = blocksInForce(await db.select().from(pluginBlocks))
    if (!blocked.size)
        return []
    const on = await db.selectDistinct({ key: pluginSettings.pluginKey }).from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
        .where(and(eq(gameAccounts.ownerId, userId), eq(pluginSettings.enabled, true), inArray(pluginSettings.pluginKey, [...blocked.keys()]))).orderBy(asc(pluginSettings.pluginKey))
    return on.map(({ key }) => ({ key, reason: blocked.get(key)!.reason }))
}
