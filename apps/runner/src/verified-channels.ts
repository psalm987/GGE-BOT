import { eq } from "drizzle-orm"
import { discordVerifiedChannels, type Db } from "@gge/db"
import type { ChannelOwnership } from "./discord-hub.ts"

type Entry = { loadedAt: number; ids: Promise<ReadonlySet<string>> }

export const loadVerifiedChannels = (db: Db) => async (ownerId: string): Promise<ReadonlySet<string>> =>
    new Set((await db.select({ channelId: discordVerifiedChannels.channelId }).from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, ownerId))).map(row => row.channelId))

/** Reads an owner's channels at most once a minute. `refresh` makes the next check read again, for a channel verified just now. */
export class VerifiedChannels implements ChannelOwnership {
    private readonly entries = new Map<string, Entry>()
    private readonly load: (ownerId: string) => Promise<ReadonlySet<string>>
    private readonly ttlMs: number
    private readonly now: () => number

    constructor(load: (ownerId: string) => Promise<ReadonlySet<string>>, { ttlMs = 60_000, now = Date.now } = {}) {
        this.load = load
        this.ttlMs = ttlMs
        this.now = now
    }

    async has(ownerId: string, channelId: string) {
        let entry = this.entries.get(ownerId)
        if (!entry || this.now() - entry.loadedAt >= this.ttlMs)
            entry = this.read(ownerId)
        return (await entry.ids).has(channelId)
    }

    refresh(ownerId: string) {
        this.entries.delete(ownerId)
    }

    private read(ownerId: string) {
        const ids = this.load(ownerId)
        const entry = { loadedAt: this.now(), ids }
        this.entries.set(ownerId, entry)
        ids.catch(() => { if (this.entries.get(ownerId) === entry) this.entries.delete(ownerId) })
        return entry
    }
}
