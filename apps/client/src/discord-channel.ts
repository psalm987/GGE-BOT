import { DiscordChannelId, type VerifiedDiscordChannels } from "@gge/contracts"

const CHANNEL_LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(?:\d+|@me)\/(\d+)(?:\/\d+)?\/?$/

/** A pasted channel link becomes its channel ID; anything else is kept as typed, trimmed. */
export function channelIdFrom(text: string) {
    const trimmed = text.trim()
    return CHANNEL_LINK.exec(trimmed)?.[1] ?? trimmed
}

/** What a Discord channel field shows below the input. `waiting` means a posted code can be typed. */
export type ChannelStep = "empty" | "invalid" | "checking" | "listFailed" | "verified" | "unverified" | "waiting"

export function channelStep({ value, lists, listFailed = false, asked }: {
    value: string
    lists: VerifiedDiscordChannels | undefined
    listFailed?: boolean
    /** The channel this page last asked a code for. */
    asked?: string
}): ChannelStep {
    if (value === "")
        return "empty"
    if (!DiscordChannelId.safeParse(value).success)
        return "invalid"
    if (!lists)
        return listFailed ? "listFailed" : "checking"
    if (lists.channelIds.includes(value))
        return "verified"
    return asked === value || lists.pendingChannelIds.includes(value) ? "waiting" : "unverified"
}
