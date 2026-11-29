import { eq } from "drizzle-orm"
import { discordVerifiedChannels, type Db } from "@gge/db"
import type { ChannelOwnership } from "./discord-hub.ts"

type Entry = { loadedAt: number; ids: Promise<ReadonlySet<string>> }

export const loadVerifiedChannels = (db: Db) => async (ownerId: string): Promise<ReadonlySet<string>> =>
    new Set((await db.select({ channelId: discordVerifiedChannels.channelId }).from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, ownerId))).map(row => row.channelId))

export class VerifiedChannels implements ChannelOwnership {
    private readonly entries = new Map<string, Entry>()
    private readonly load: (ownerId: string) => Promise<ReadonlySet<string>>
    private readonly ttlMs: number
    private readonly recheckMs: number
    private readonly now: () => number

    constructor(load: (ownerId: string) => Promise<ReadonlySet<string>>, { ttlMs = 60_000, recheckMs = 10_000, now = Date.now } = {}) {
        this.load = load
        this.ttlMs = ttlMs
        this.recheckMs = recheckMs
        this.now = now
    }

    async has(ownerId: string, channelId: string) {
        let entry = this.entries.get(ownerId)
        if (!entry || this.now() - entry.loadedAt >= this.ttlMs)
            entry = this.read(ownerId)
        if ((await entry.ids).has(channelId))
            return true
        if (this.now() - entry.loadedAt < this.recheckMs)
            return false
        return (await this.read(ownerId).ids).has(channelId)
    }

    private read(ownerId: string) {
        const ids = this.load(ownerId)
        const entry = { loadedAt: this.now(), ids }
        this.entries.set(ownerId, entry)
        ids.catch(() => { if (this.entries.get(ownerId) === entry) this.entries.delete(ownerId) })
        return entry
    }
}
