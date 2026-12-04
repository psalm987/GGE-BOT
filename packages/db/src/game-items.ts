import { isNotNull } from "drizzle-orm"
import type { Db } from "./index.ts"
import { gameItems } from "./schema.ts"

/** Each game item that a later version replaces, mapped to that version (`game_items.superseded_by`). */
export async function latestItemVersions(db: Pick<Db, "select">): Promise<Map<number, number>> {
    const rows = await db.select({ id: gameItems.id, supersededBy: gameItems.supersededBy }).from(gameItems).where(isNotNull(gameItems.supersededBy))
    return new Map(rows.map(row => [row.id, row.supersededBy!]))
}
