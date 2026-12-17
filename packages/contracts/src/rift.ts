import * as z from "zod"

const count = z.number().int().min(0)

/** One level of a raid boss's reward ladder: what a player with `minPoints` on that level gets once the boss falls. */
export const RiftLevel = z.object({
    level: z.number().int().positive(),
    minPoints: count,
    riftCoins: count,
    troops: count,
    lootBox: z.boolean(),
})
export type RiftLevel = z.infer<typeof RiftLevel>

/**
 * The Rift Raid boss and the player's points as the plugin last read them, in the worker's status report as `rift`. After
 * Lazy Lord's be/plugins/attack/attackRift.js status. `bossId` names the boss (`riftBoss_<id>` in the bot's catalog). `level` and
 * `needed` are null while the game's level is not in the item tables, and `points` counts the player's points on the
 * current level only. `levels` is the boss's reward ladder, worst reward first.
 */
export const RiftStatus = z.object({
    bossId: z.number().int().positive(),
    active: z.boolean(),
    level: z.number().int().positive().nullable(),
    health: z.number().min(0).max(100),
    points: count,
    needed: count.nullable(),
    onlyLevelRewards: z.boolean(),
    levels: z.array(RiftLevel).max(30),
})
export type RiftStatus = z.infer<typeof RiftStatus>
