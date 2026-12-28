import * as z from "zod"

/**
 * The services the Overseers module manages, in the order its page lists them: the King's Market's, then the boosts of
 * the Global Effect Buff event. Each id is also the prefix of its options (`foodAuto`, `foodBelow`, `foodMaxPrice`; a
 * boost has no `Below`, as it lasts until its event ends) and names its text (`overseerName<Id>` in the bot's catalog).
 */
export const OVERSEER_SERVICES = [
    { id: "marauder", category: "marauder" },
    { id: "food", category: "production" },
    { id: "stone", category: "production" },
    { id: "wood", category: "production" },
    { id: "mead", category: "production" },
    { id: "beef", category: "production" },
    { id: "honey", category: "production" },
    { id: "taxCollector", category: "other" },
    { id: "drillInstructor", category: "other" },
    { id: "speedBoost", category: "globalEffect" },
] as const
export const OverseerServiceId = z.enum(OVERSEER_SERVICES.map(service => service.id) as [string, ...string[]])
export type OverseerServiceId = z.infer<typeof OverseerServiceId>

/** What one check of a service ended in. "wouldBuy" is a purchase the module only wrote down. */
export const OverseerOutcome = z.enum(["bought", "wouldBuy", "skipped", "refused", "notVerified"])
export type OverseerOutcome = z.infer<typeof OverseerOutcome>

/** Why a service was skipped, or why a purchase was only written down. Each is `overseerReason<Reason>` in the bot's catalog. */
export const OverseerReason = z.enum([
    "notDue", "stateUnknown", "offerMissing", "eventOff", "overCap", "belowFloor", "unknownBalance", "overDaily", "priceChanged", "cooldown",
    "logOnly", "unconfirmed", "refused", "noReply", "notVerified",
])
export type OverseerReason = z.infer<typeof OverseerReason>

const at = z.number().int()
const rubies = z.number().int().min(0)

/** One line of the module's history. `discount` is the market's sale badge in percent, when the offer had one. */
export const OverseerHistoryEntry = z.object({
    at, id: OverseerServiceId, outcome: OverseerOutcome, reason: OverseerReason.nullable(), price: rubies.nullable(), discount: z.number().int().min(0).max(100).nullable(),
})
export type OverseerHistoryEntry = z.infer<typeof OverseerHistoryEntry>

/** What the market offered for a service at the last check, read from the game and never assumed. */
export const OverseerOffer = z.object({ price: rubies, seconds: z.number().int().positive().nullable(), discount: z.number().int().min(0).max(100).nullable() })
export type OverseerOffer = z.infer<typeof OverseerOffer>

/**
 * The Overseers module as the worker last reported it, as `overseers` in its status. `active`, `due` and `endsAt` are null while the
 * game's answer for the service has not been read. `spentToday` counts the UTC day that ends at `spentResetsAt`, so a card read later shows 0. A service's last result is the newest entry of `history` that names it.
 */
export const OverseersStatus = z.object({
    logOnly: z.boolean(),
    master: z.boolean(),
    checkedAt: at.nullable(),
    nextCheckAt: at.nullable(),
    lastBoughtAt: at.nullable(),
    spentToday: rubies,
    spentResetsAt: at,
    dailyRubies: rubies,
    services: z.array(z.object({
        id: OverseerServiceId, enabled: z.boolean(), due: z.boolean().nullable(), active: z.boolean().nullable(), endsAt: at.nullable(), offer: OverseerOffer.nullable(),
    })).max(OVERSEER_SERVICES.length),
    history: z.array(OverseerHistoryEntry).max(30),
})
export type OverseersStatus = z.infer<typeof OverseersStatus>
