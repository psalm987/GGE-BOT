import * as z from "zod"

/** How many of an account's latest actions the live map's feed keeps. */
export const ACTIONS_KEPT = 50
/** How many of those may be attacks. A busy bot sends dozens an hour, which would push everything else out. */
export const ATTACKS_KEPT = 30

const name = z.string().min(1).max(64)
const amount = z.number().int().min(0)

/** `tag` is the script whose log line tells of the action, as that line's tag; `at` is when it happened, epoch milliseconds. */
const happened = { tag: name, at: z.number().int() }
/** `dryRun` means the player's dry run only wrote in the logs what the bot would do. */
const reported = { ...happened, dryRun: z.boolean().default(false) }

/** Where a purchase was made: an event's shop, the Overseers, or the armourer topping up tools. */
export const ActionShop = z.enum(["eventShop", "overseer", "armourer"])

const attackSent = z.object({ kind: z.literal("attackSent"), ...reported, kingdom: z.number().int(), x: z.number().int(), y: z.number().int(), troops: amount, tools: amount })
const stationed = z.object({ kind: z.literal("stationed"), ...reported, castle: name, destination: name })
const recalled = z.object({ kind: z.literal("recalled"), ...reported, castle: name })
const gatesBought = z.object({ kind: z.literal("gatesBought"), ...reported, castle: name, rubies: amount })
/** `plugin` names an event shop by its plugin key; `item` is the bot-catalog key of what was bought, when one names it. */
const bought = z.object({ kind: z.literal("bought"), ...reported, shop: ActionShop, plugin: name.nullable(), item: name.nullable(), amount, cost: amount })
/** The game refused a request, as the account's Problems list counts it; `count` refusals in a row came alike. Only the runner writes these. */
const refused = z.object({ kind: z.literal("refused"), ...happened, command: z.string().min(1).max(32), error: z.string().min(1).max(64), count: z.number().int().min(1) })

/** A worker's BotAction message: something the bot just did that the live map's feed shows. */
export const BotActionReport = z.discriminatedUnion("kind", [attackSent, stationed, recalled, gatesBought, bought])
export type BotActionReport = z.infer<typeof BotActionReport>

/** The log line that tells of an action: its id and tag. Null when none came. */
const logLine = { log: z.object({ id: z.number().int(), tag: name }).nullable() }

/** One entry of the live map's feed: what the bot did, and the log line that tells of it. */
export const FeedAction = z.discriminatedUnion("kind", [
    attackSent.extend(logLine), stationed.extend(logLine), recalled.extend(logLine), gatesBought.extend(logLine), bought.extend(logLine), refused.extend(logLine),
])
export type FeedAction = z.infer<typeof FeedAction>
