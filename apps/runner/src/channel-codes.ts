import { and, eq, gt, isNull } from "drizzle-orm"
import { discordChannelCodes, type Db } from "@gge/db"
import { CHANNEL_CODE } from "@gge/contracts"

export const codeMessage = (code: string) =>
    `A code was asked for to link this channel to a GGE Bot account. The code is \`${code}\`. It works for ${CHANNEL_CODE.lifetimeMs / 60_000} minutes. If nobody here asked, ignore this message.`

export type CodePosterOptions = {
    db: Db
    send(channelId: string, content: string): Promise<unknown>
    /** Called once for each code typed back since the poster started, with the player who typed it. */
    onConfirmed?(ownerId: string): void
    logger?: Pick<Console, "warn">
}

export class ChannelCodePoster {
    private readonly options: CodePosterOptions
    private busy = false
    private confirmedAfter = new Date()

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
        const confirmed = await db.select({ userId: discordChannelCodes.userId, usedAt: discordChannelCodes.usedAt }).from(discordChannelCodes)
            .where(gt(discordChannelCodes.usedAt, this.confirmedAfter))
        for (const { userId, usedAt } of confirmed) {
            onConfirmed(userId)
            if (usedAt! > this.confirmedAfter)
                this.confirmedAfter = usedAt!
        }
    }
}
