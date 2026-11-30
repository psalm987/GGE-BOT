import * as z from "zod"

/** A Discord channel id: a decimal number of 17 to 20 digits. */
export const DiscordChannelId = z.string().regex(/^\d{17,20}$/)

/** The one channel a player's connection, reconnect and stop lines go to; null posts nothing. */
export const DiscordStatusChannel = z.object({ channelId: DiscordChannelId.nullable() })
export type DiscordStatusChannel = z.infer<typeof DiscordStatusChannel>

/**
 * `perHour` counts a player's codes and `perChannelPerHour` a channel's, from every player; a code the bot couldn't post counts toward neither.
 * A player with no code in a channel this hour still gets one there past `perChannelPerHour`. `failedPerHour` counts a player's codes Discord refused.
 */
export const CHANNEL_CODE = { digits: 6, lifetimeMs: 10 * 60_000, wrongTries: 5, perHour: 3, perChannelPerHour: 5, failedPerHour: 10 } as const

/** The post error the runner records when the site has no Discord bot set up. */
export const CODE_NOT_CONFIGURED = "not_configured"

export const DiscordChannelCode = z.string().regex(new RegExp(`^\\d{${CHANNEL_CODE.digits}}$`))

export const DiscordChannelVerification = z.object({ channelId: DiscordChannelId, code: DiscordChannelCode })
export type DiscordChannelVerification = z.infer<typeof DiscordChannelVerification>

/** `pendingChannelIds` have a posted code that can still be typed. */
export const VerifiedDiscordChannels = z.object({ channelIds: z.array(DiscordChannelId), pendingChannelIds: z.array(DiscordChannelId) })
export type VerifiedDiscordChannels = z.infer<typeof VerifiedDiscordChannels>
