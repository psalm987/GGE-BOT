import { randomInt } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { and, desc, eq, gt, sql } from "drizzle-orm"
import { CHANNEL_CODE, type PluginCatalogEntry, type PluginSettings } from "@gge/contracts"
import { discordChannelCodes, discordVerifiedChannels, users, type Db } from "@gge/db"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">

/** How long a request for a code waits for the runner's bot to post it. */
const POST_WAIT = { pollMs: 200, timeoutMs: 8000 }

export async function verifiedChannelIds(db: Reader, userId: string) {
    const rows = await db.select({ channelId: discordVerifiedChannels.channelId }).from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, userId))
    return rows.map(row => row.channelId).sort()
}

/** Refuses the first of these channels the player has not proved they control. */
export async function assertVerified(db: Reader, userId: string, channelIds: string[]) {
    if (!channelIds.length)
        return
    const verified = new Set(await verifiedChannelIds(db, userId))
    const unverified = channelIds.find(id => !verified.has(id))
    if (unverified)
        throw fail("BAD_REQUEST", "DISCORD_CHANNEL_UNVERIFIED", { channel: unverified })
}

/** The channel IDs a plugin settings object holds in its Channel options; an empty one holds none. */
export function channelsIn(catalog: PluginCatalogEntry[], settings: PluginSettings) {
    const keys = new Map(catalog.map(entry => [entry.key, entry.options.filter(def => def.type === "Channel").map(def => def.key)]))
    return Object.entries(settings).flatMap(([pluginKey, setting]) =>
        (keys.get(pluginKey) ?? []).flatMap(key => {
            const value = setting.options[key]
            return typeof value === "string" && value !== "" ? [value] : []
        }))
}

/** Queues a code for the runner's bot to post in the channel, and waits until it has. */
export async function requestChannelCode(db: Db, userId: string, channelId: string, wait = POST_WAIT) {
    const queued = await db.transaction(async tx => {
        // Takes turns with this player's other requests, so the hourly limit can't be passed by asking at once.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
        if ((await verifiedChannelIds(tx, userId)).includes(channelId))
            return undefined
        const [{ recent }] = await tx.select({ recent: sql<number>`count(*)::int` }).from(discordChannelCodes)
            .where(and(eq(discordChannelCodes.userId, userId), gt(discordChannelCodes.createdAt, sql`now() - interval '1 hour'`))) as [{ recent: number }]
        if (recent >= CHANNEL_CODE.perHour)
            throw fail("TOO_MANY_REQUESTS", "DISCORD_CODE_LIMIT")
        const code = String(randomInt(10 ** CHANNEL_CODE.digits)).padStart(CHANNEL_CODE.digits, "0")
        const [row] = await tx.insert(discordChannelCodes)
            .values({ userId, channelId, code, expiresAt: new Date(Date.now() + CHANNEL_CODE.lifetimeMs) })
            .returning({ id: discordChannelCodes.id })
        return row!.id
    })
    if (queued)
        await waitForPost(db, queued, wait)
}

async function waitForPost(db: Reader, id: string, { pollMs, timeoutMs }: typeof POST_WAIT) {
    const deadline = Date.now() + timeoutMs
    do {
        const [row] = await db.select({ postedAt: discordChannelCodes.postedAt, postError: discordChannelCodes.postError }).from(discordChannelCodes).where(eq(discordChannelCodes.id, id))
        if (row?.postedAt)
            return
        if (row?.postError)
            throw fail("BAD_REQUEST", "DISCORD_POST_FAILED")
        await sleep(pollMs)
    } while (Date.now() < deadline)
    throw fail("SERVICE_UNAVAILABLE", "DISCORD_BOT_SLOW")
}

/** Checks the newest code the bot posted for this player and channel. Wrong tries are kept even though the call fails. */
export async function confirmChannelCode(db: Db, userId: string, { channelId, code }: { channelId: string; code: string }) {
    const refusal = await db.transaction(async tx => {
        const [row] = await tx.select().from(discordChannelCodes)
            .where(and(eq(discordChannelCodes.userId, userId), eq(discordChannelCodes.channelId, channelId)))
            .orderBy(desc(discordChannelCodes.createdAt)).limit(1).for("update")
        if (!row?.postedAt || row.usedAt)
            return fail("BAD_REQUEST", "DISCORD_CODE_NONE")
        if (row.expiresAt.getTime() <= Date.now())
            return fail("BAD_REQUEST", "DISCORD_CODE_EXPIRED")
        if (row.wrongTries >= CHANNEL_CODE.wrongTries)
            return fail("TOO_MANY_REQUESTS", "DISCORD_CODE_TRIES")
        if (row.code !== code) {
            await tx.update(discordChannelCodes).set({ wrongTries: row.wrongTries + 1 }).where(eq(discordChannelCodes.id, row.id))
            return fail("BAD_REQUEST", "DISCORD_CODE_WRONG")
        }
        await tx.update(discordChannelCodes).set({ usedAt: new Date() }).where(eq(discordChannelCodes.id, row.id))
        await tx.insert(discordVerifiedChannels).values({ userId, channelId, source: "code" }).onConflictDoNothing()
        return undefined
    })
    if (refusal)
        throw refusal
}
