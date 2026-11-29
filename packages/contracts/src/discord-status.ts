import * as z from "zod"

/** A Discord channel id: a decimal number of 17 to 20 digits. */
export const DiscordChannelId = z.string().regex(/^\d{17,20}$/)

/** The one channel a player's connection, reconnect and stop lines go to; null posts nothing. */
export const DiscordStatusChannel = z.object({ channelId: DiscordChannelId.nullable() })
export type DiscordStatusChannel = z.infer<typeof DiscordStatusChannel>

/** What proving a channel takes: the bot posts a six-digit code there and the player types it back. */
export const CHANNEL_CODE = { digits: 6, lifetimeMs: 10 * 60_000, wrongTries: 5, perHour: 3 } as const

export const DiscordChannelCode = z.string().regex(new RegExp(`^\\d{${CHANNEL_CODE.digits}}$`))

export const DiscordChannelVerification = z.object({ channelId: DiscordChannelId, code: DiscordChannelCode })
export type DiscordChannelVerification = z.infer<typeof DiscordChannelVerification>

/** The channels the player has proved they control; only these may be saved or used by their bots. */
export const VerifiedDiscordChannels = z.object({ channelIds: z.array(DiscordChannelId) })
export type VerifiedDiscordChannels = z.infer<typeof VerifiedDiscordChannels>
