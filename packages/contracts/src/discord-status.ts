import * as z from "zod"

/** A Discord channel id: a decimal number of 17 to 20 digits. */
export const DiscordChannelId = z.string().regex(/^\d{17,20}$/)

/** The one channel a player's connection, reconnect and stop lines go to; null posts nothing. */
export const DiscordStatusChannel = z.object({ channelId: DiscordChannelId.nullable() })
export type DiscordStatusChannel = z.infer<typeof DiscordStatusChannel>

export const CHANNEL_CODE = { digits: 6, lifetimeMs: 10 * 60_000, wrongTries: 5, perHour: 3 } as const

export const DiscordChannelCode = z.string().regex(new RegExp(`^\\d{${CHANNEL_CODE.digits}}$`))

export const DiscordChannelVerification = z.object({ channelId: DiscordChannelId, code: DiscordChannelCode })
export type DiscordChannelVerification = z.infer<typeof DiscordChannelVerification>

export const VerifiedDiscordChannels = z.object({ channelIds: z.array(DiscordChannelId) })
export type VerifiedDiscordChannels = z.infer<typeof VerifiedDiscordChannels>
