import { and, eq, sql } from "drizzle-orm"
import { ShopEntry, type ShopListed } from "@gge/contracts"
import type { Db } from "./index.ts"
import { botStatus, gameAccounts, serverShopEvents } from "./schema.ts"

/** A shop event's list as a bot on the server last saw it. */
export type SharedShopList = { entry: ShopEntry; endsAt: Date; seenAt: Date }

/** Keeps `listed` as server `serverId`'s list of its event, seen now, unless a list seen later is kept. */
export async function saveShopListed(db: Pick<Db, "insert">, serverId: number, { eventId, endsAt, entry }: ShopListed) {
    await db.insert(serverShopEvents).values({ serverId, eventId, entry, endsAt: new Date(endsAt) }).onConflictDoUpdate({
        target: [serverShopEvents.serverId, serverShopEvents.eventId],
        set: { entry, endsAt: new Date(endsAt), seenAt: sql`excluded.seen_at` },
        setWhere: sql`excluded.seen_at >= ${serverShopEvents.seenAt}`,
    })
}

/**
 * What a Store read of event `eventId` needs for account `accountId` while its bot is not running: the account's
 * last status report (null when it has none) and its server's list of the event, when a bot on that server listed it.
 * Undefined when the account doesn't exist.
 */
export async function readSharedShopList(db: Pick<Db, "select">, accountId: string, eventId: number): Promise<{ report: unknown; listed?: SharedShopList } | undefined> {
    const [row] = await db.select({ report: botStatus.resources, entry: serverShopEvents.entry, endsAt: serverShopEvents.endsAt, seenAt: serverShopEvents.seenAt })
        .from(gameAccounts)
        .leftJoin(botStatus, eq(botStatus.accountId, gameAccounts.id))
        .leftJoin(serverShopEvents, and(eq(serverShopEvents.serverId, gameAccounts.serverId), eq(serverShopEvents.eventId, eventId)))
        .where(eq(gameAccounts.id, accountId))
    if (!row)
        return undefined
    const entry = ShopEntry.safeParse(row.entry)
    return { report: row.report ?? null, ...(entry.success && row.endsAt && row.seenAt && { listed: { entry: entry.data, endsAt: row.endsAt, seenAt: row.seenAt } }) }
}
