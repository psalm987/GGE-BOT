import * as z from "zod"

/** A Discord channel id: a decimal number of 17 to 20 digits. */
export const DiscordChannelId = z.string().regex(/^\d{17,20}$/)

/** The one channel a player's connection, reconnect and stop lines go to; null posts nothing. */
export const DiscordStatusChannel = z.object({ channelId: DiscordChannelId.nullable() })
export type DiscordStatusChannel = z.infer<typeof DiscordStatusChannel>
