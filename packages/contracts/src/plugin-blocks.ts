import * as z from "zod"

/** Plugins that do part of another plugin's work even while that one is off, so blocking the first stops them too. */
export const RUNS_INSIDE: Record<string, string[]> = { refineryToolsmith: ["recruitTools"] }

export const PluginBlock = z.object({ reason: z.string(), since: z.date() })
export type PluginBlock = z.infer<typeof PluginBlock>

/** Every plugin the blocks stop. One stopped through another has that one's reason, unless it is blocked itself. */
export function blocksInForce(blocks: { pluginKey: string; reason: string; createdAt: Date }[]): Map<string, PluginBlock> {
    const own = blocks.map(b => [b.pluginKey, { reason: b.reason, since: b.createdAt }] as const)
    return new Map([...own.flatMap(([key, block]) => (RUNS_INSIDE[key] ?? []).map(inside => [inside, block] as const)), ...own])
}

export const BlockPlugin = z.object({ key: z.string().trim().min(1).max(100), reason: z.string().trim().min(1).max(300) })

export const AdminPlugin = z.object({
    key: z.string(),
    category: z.literal("attack").nullable(),
    /** Plugins that every bot or other plugins load, and ones no longer in this version, can't be blocked. */
    blockable: z.boolean(),
    /** False for a block whose plugin left the catalog in a release. */
    inCatalog: z.boolean(),
    /** Accounts with it on. */
    enabled: z.number().int(),
    /** The accounts wanted running that a block or its removal logs in again: those with it, or a plugin it stops, on. */
    running: z.number().int(),
    /** The plugins a block of this one stops as well. */
    alsoStops: z.array(z.string()),
    block: PluginBlock.extend({ by: z.string().nullable() }).nullable(),
})
export type AdminPlugin = z.infer<typeof AdminPlugin>
