import { and, eq, gt, isNull, sql } from "drizzle-orm"
import { discordChannelCodes, type Db } from "@gge/db"
import { CHANNEL_CODE } from "@gge/contracts"

/**
 * How far back typed codes are looked for. A code's `usedAt` is stamped before its transaction commits, so it can show up after a later one;
 * a tick held up by slow posts also falls behind. A refresh missed past this still lands within the channel cache's minute.
 */
const CONFIRMED_SINCE = sql`now() - interval '2 minutes'`

export const codeMessage = (code: string) =>
    `A code was asked for to link this channel to a GGE Bot account. The code is \`${code}\`. It works for ${CHANNEL_CODE.lifetimeMs / 60_000} minutes. If nobody here asked, ignore this message.`

export type CodePosterOptions = {
    db: Db
    send(channelId: string, content: string): Promise<unknown>
    /** Called once for each code typed back, with the player who typed it, including codes typed shortly before the poster started. */
    onConfirmed?(ownerId: string): void
    logger?: Pick<Console, "warn">
}

export class ChannelCodePoster {
    private readonly options: CodePosterOptions
    private busy = false
    /** The typed codes the last tick saw, so each is announced once whatever order they commit in. */
    private announced = new Set<string>()

    constructor(options: CodePosterOptions) {
        this.options = options
    }

    async tick() {
        if (this.busy)
            return
        this.busy = true
        try {
            await this.postWaiting()
            await this.announceConfirmed()
        } finally {
            this.busy = false
        }
    }

    private async postWaiting() {
        const { db } = this.options
        const waiting = await db.select().from(discordChannelCodes)
            .where(and(isNull(discordChannelCodes.postedAt), isNull(discordChannelCodes.postError), gt(discordChannelCodes.expiresAt, new Date())))
            .orderBy(discordChannelCodes.createdAt).limit(20)
        for (const row of waiting) {
            if (row.expiresAt <= new Date())
                continue
            const outcome = await this.options.send(row.channelId, codeMessage(row.code)).then(
                () => ({ postedAt: new Date() }),
                (error: { code?: unknown; message?: string }) => {
                    this.options.logger?.warn(`Posting a channel code to ${row.channelId} failed: ${error.message ?? error}`)
                    return { postError: String(error.code ?? "error") }
                },
            )
            await db.update(discordChannelCodes).set(outcome).where(eq(discordChannelCodes.id, row.id))
        }
    }

    private async announceConfirmed() {
        const { db, onConfirmed } = this.options
        if (!onConfirmed)
            return
        const confirmed = await db.select({ id: discordChannelCodes.id, userId: discordChannelCodes.userId }).from(discordChannelCodes)
            .where(gt(discordChannelCodes.usedAt, CONFIRMED_SINCE))
        for (const { id, userId } of confirmed)
            if (!this.announced.has(id))
                onConfirmed(userId)
        this.announced = new Set(confirmed.map(row => row.id))
    }
}
