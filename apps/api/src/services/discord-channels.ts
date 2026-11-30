import { randomInt } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { and, desc, eq, gt, isNotNull, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm"
import { CHANNEL_CODE, CODE_NOT_CONFIGURED } from "@gge/contracts"
import { discordChannelCodes, discordVerifiedChannels, users, type Db } from "@gge/db"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">

const POST_WAIT = { pollMs: 200, timeoutMs: 8000 }

export async function verifiedChannelIds(db: Reader, userId: string) {
    const rows = await db.select({ channelId: discordVerifiedChannels.channelId }).from(discordVerifiedChannels).where(eq(discordVerifiedChannels.userId, userId))
    return rows.map(row => row.channelId).sort()
}

export async function verifiedDiscordChannels(db: Reader, userId: string) {
    const [channelIds, pending] = await Promise.all([
        verifiedChannelIds(db, userId),
        db.select({ channelId: discordChannelCodes.channelId }).from(discordChannelCodes).where(and(
            eq(discordChannelCodes.userId, userId), isNotNull(discordChannelCodes.postedAt), isNull(discordChannelCodes.usedAt),
            gt(discordChannelCodes.expiresAt, sql`now()`), lt(discordChannelCodes.wrongTries, CHANNEL_CODE.wrongTries))),
    ])
    return { channelIds, pendingChannelIds: [...new Set(pending.map(row => row.channelId))].filter(id => !channelIds.includes(id)).sort() }
}

export async function assertVerified(db: Reader, userId: string, channelId: string) {
    if (!(await verifiedChannelIds(db, userId)).includes(channelId))
        throw fail("BAD_REQUEST", "DISCORD_CHANNEL_UNVERIFIED", { channel: channelId })
}

export async function assertChoicesVerified(db: Reader, userId: string, choices: { where: string; channel: string }[]) {
    if (!choices.length)
        return
    const verified = new Set(await verifiedChannelIds(db, userId))
    const unverified = choices.find(choice => !verified.has(choice.channel))
    if (unverified)
        throw fail("BAD_REQUEST", "PLUGIN_OPTION_CHANNEL", unverified)
}

const lastHour = gt(discordChannelCodes.createdAt, sql`now() - interval '1 hour'`)

/** This last hour's codes the bot posted or may still post. One that failed to post, or expired unposted, isn't counted. */
const countCodes = async (db: Reader, ...who: SQL[]) =>
    (await db.select({ count: sql<number>`count(*)::int` }).from(discordChannelCodes).where(and(...who, lastHour,
        or(isNotNull(discordChannelCodes.postedAt), and(isNull(discordChannelCodes.postError), gt(discordChannelCodes.expiresAt, sql`now()`))))))[0]!.count

/** This last hour's codes Discord refused, which bound how many channels a player can probe. A site without Discord refuses before anything is sent, so it doesn't count. */
const countFailedPosts = async (db: Reader, userId: string) =>
    (await db.select({ count: sql<number>`count(*)::int` }).from(discordChannelCodes).where(and(eq(discordChannelCodes.userId, userId), lastHour,
        ne(discordChannelCodes.postError, CODE_NOT_CONFIGURED))))[0]!.count

export async function requestChannelCode(db: Db, userId: string, channelId: string, wait = POST_WAIT) {
    const queued = await db.transaction(async tx => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('discord_channel_codes'), hashtext(${channelId}))`)
        if ((await verifiedChannelIds(tx, userId)).includes(channelId))
            return undefined
        if (await countCodes(tx, eq(discordChannelCodes.userId, userId)) >= CHANNEL_CODE.perHour)
            throw fail("TOO_MANY_REQUESTS", "DISCORD_CODE_LIMIT")
        if (await countFailedPosts(tx, userId) >= CHANNEL_CODE.failedPerHour)
            throw fail("TOO_MANY_REQUESTS", "DISCORD_POST_FAIL_LIMIT")
        // A player with no code in this channel this hour gets one even when the channel is at its limit, so other players can't use up that limit to lock them out.
        if (await countCodes(tx, eq(discordChannelCodes.userId, userId), eq(discordChannelCodes.channelId, channelId)) > 0
            && await countCodes(tx, eq(discordChannelCodes.channelId, channelId)) >= CHANNEL_CODE.perChannelPerHour)
            throw fail("TOO_MANY_REQUESTS", "DISCORD_CHANNEL_CODE_LIMIT")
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
        if (row?.postError === CODE_NOT_CONFIGURED)
            throw fail("SERVICE_UNAVAILABLE", "DISCORD_NOT_CONFIGURED")
        if (row?.postError)
            throw fail("BAD_REQUEST", "DISCORD_POST_FAILED")
        await sleep(pollMs)
    } while (Date.now() < deadline)
    throw fail("SERVICE_UNAVAILABLE", "DISCORD_BOT_SLOW")
}

export async function confirmChannelCode(db: Db, userId: string, { channelId, code }: { channelId: string; code: string }) {
    const refusal = await db.transaction(async tx => {
        const [row] = await tx.select().from(discordChannelCodes)
            .where(and(eq(discordChannelCodes.userId, userId), eq(discordChannelCodes.channelId, channelId), isNotNull(discordChannelCodes.postedAt)))
            .orderBy(desc(discordChannelCodes.createdAt)).limit(1).for("update")
        if (!row || row.usedAt)
            return fail("BAD_REQUEST", "DISCORD_CODE_NONE")
        if (row.expiresAt.getTime() <= Date.now())
            return fail("BAD_REQUEST", "DISCORD_CODE_EXPIRED")
        if (row.wrongTries >= CHANNEL_CODE.wrongTries)
            return fail("TOO_MANY_REQUESTS", "DISCORD_CODE_TRIES")
        if (row.code !== code) {
            await tx.update(discordChannelCodes).set({ wrongTries: row.wrongTries + 1 }).where(eq(discordChannelCodes.id, row.id))
            return fail("BAD_REQUEST", "DISCORD_CODE_WRONG")
        }
        await tx.update(discordChannelCodes).set({ usedAt: sql`now()` }).where(eq(discordChannelCodes.id, row.id))
        await tx.insert(discordVerifiedChannels).values({ userId, channelId, source: "code" }).onConflictDoNothing()
        return undefined
    })
    if (refusal)
        throw refusal
}
