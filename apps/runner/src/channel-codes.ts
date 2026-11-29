import { and, eq, gt, isNull } from "drizzle-orm"
import { discordChannelCodes, type Db } from "@gge/db"
import { CHANNEL_CODE } from "@gge/contracts"

/** The message that carries a code. It says what happened and mentions nobody. */
export const codeMessage = (code: string) =>
    `A code was asked for to link this channel to a GGE Bot account. The code is \`${code}\`. It works for ${CHANNEL_CODE.lifetimeMs / 60_000} minutes. If nobody here asked, ignore this message.`

export type CodePosterOptions = {
    db: Db
    send(channelId: string, content: string): Promise<unknown>
    logger?: Pick<Console, "warn">
}

/** Posts the codes the API queued, one message each, and records for each whether the bot could post it. */
export class ChannelCodePoster {
    private readonly options: CodePosterOptions
    private busy = false

    constructor(options: CodePosterOptions) {
        this.options = options
    }

    async tick() {
        if (this.busy)
            return
        this.busy = true
        try {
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
        } finally {
            this.busy = false
        }
    }
}
