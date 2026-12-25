import * as z from "zod"

const At = z.iso.datetime()

/**
 * What the bot was doing before a ban, as the runner saved it when a login was refused. Times are ISO strings, as the
 * column is jsonb. Raise `version` when a field changes meaning.
 */
export const BanSnapshot = z.object({
    version: z.literal(1),
    /** The game's reason. */
    reason: z.string(),
    runnerVersion: z.string(),
    /** The humanize flags the account's bot ran with. */
    humanize: z.record(z.string(), z.boolean()),
    /** Each plugin that was on, with its options. */
    plugins: z.record(z.string(), z.record(z.string(), z.unknown())),
    /** Never the proxy's URL, which holds its password. */
    proxy: z.object({ id: z.uuid(), label: z.string(), hostHint: z.string() }).nullable(),
    /** The runs open at any time from 24 hours before the bot last played, oldest first. The one that found the ban has no end. */
    runs: z.array(z.object({ id: z.number().int(), startedAt: At, loggedInAt: At.nullable(), endedAt: At.nullable(), endReason: z.string().nullable(), error: z.string().nullable() })),
    /** The game's refusals by hour over the same time. */
    problems: z.array(z.object({ hour: At, plugin: z.string(), command: z.string(), error: z.string(), count: z.number().int() })),
    /** Every log line still kept for the account, oldest first. `parts` is the worker's raw line. */
    logs: z.array(z.object({ ts: At, level: z.number().int(), message: z.string(), parts: z.unknown(), plugin: z.string().nullable() })),
})
export type BanSnapshot = z.infer<typeof BanSnapshot>
