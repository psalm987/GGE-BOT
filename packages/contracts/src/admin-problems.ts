import * as z from "zod"

/** Each range is the current part-hour plus this many whole hours before it, as counts are kept by the hour. */
export const PROBLEM_RANGES = { "1h": 1, "24h": 24, "7d": 168 } as const
export const ProblemRange = z.enum(["1h", "24h", "7d"])
export type ProblemRange = z.infer<typeof ProblemRange>

export const PROBLEM_GROUPS_MAX = 200
export const PROBLEM_ACCOUNTS_MAX = 200

/** A plugin key, or the core script a refusal was filed under. */
export const PluginName = z.string().trim().min(1).max(100)
export const ServerId = z.number().int().positive().max(2 ** 31 - 1)

export const ProblemsInput = z.object({ range: ProblemRange, plugin: PluginName.optional(), serverId: ServerId.optional() })

/** One kind of refusal over the range, across accounts. */
export const ProblemGroup = z.object({
    plugin: z.string(),
    command: z.string(),
    error: z.string(),
    accounts: z.number().int(),
    count: z.number().int(),
    /** The count over the same number of whole hours just before the range. */
    previous: z.number().int(),
    /** The start of the hour it was last seen in. */
    lastHour: z.date(),
})
export type ProblemGroup = z.infer<typeof ProblemGroup>

export const ProblemsOverview = z.object({
    /** The first hour with any count; null before the first. */
    since: z.date().nullable(),
    /** How many hours the range's counts cover, to show them per hour. */
    hours: z.number().positive(),
    /** The hours the previous counts cover; null when counting began too late to compare. */
    previousHours: z.number().positive().nullable(),
    /** Most accounts first, then most refusals. At most PROBLEM_GROUPS_MAX. */
    groups: z.array(ProblemGroup),
    /** All groups, also those past the limit. */
    total: z.number().int(),
    /** Every plugin with a refusal in the range on the chosen server, for the filter. */
    plugins: z.array(z.string()),
})
export type ProblemsOverview = z.infer<typeof ProblemsOverview>

export const ProblemAccountsInput = z.object({ range: ProblemRange, plugin: z.string().max(200), command: z.string().max(200), error: z.string().max(200), serverId: ServerId.optional() })
export const ProblemAccount = z.object({
    accountId: z.uuid(),
    name: z.string(),
    ownerId: z.uuid(),
    owner: z.string(),
    serverLabel: z.string(),
    count: z.number().int(),
    lastHour: z.date(),
})
