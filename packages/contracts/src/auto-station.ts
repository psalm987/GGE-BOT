import * as z from "zod"

/**
 * Where Auto Station stands with one castle under player attack: troops due to leave, leaving now, stationed in an
 * alliance castle, being called home, behind gates it opened, left home with nothing to protect them, with nothing to
 * move, or stationed by an earlier run of the bot.
 */
export const StationPhase = z.enum(["threatened", "evacuating", "stationed", "recalling", "gated", "unprotected", "empty", "restored"])
export type StationPhase = z.infer<typeof StationPhase>

/** A time in ms since the epoch. */
const at = z.number().int()

/** One castle Auto Station protects, and what it plans for the castle's troops. */
export const StationThreat = z.object({
    kingdom: z.number().int(),
    castleId: z.number().int(),
    name: z.string().max(64),
    x: z.number().int(),
    y: z.number().int(),
    phase: StationPhase,
    /** Attacks on the castle still on their way. */
    attacks: z.number().int().min(0),
    /** When the first of them lands; null once none is on its way. */
    landsAt: at.nullable(),
    /** When the troops leave; null when no time is set. */
    leavesAt: at.nullable(),
    /** When the stationed troops are called home; null while it isn't set. */
    recallAt: at.nullable(),
    /** Some troops stayed home after the troops left. */
    troopsLeftHome: z.boolean(),
})
export type StationThreat = z.infer<typeof StationThreat>

/** Auto Station's plan for each castle under player attack, in the worker's status report as `autoStation`. */
export const AutoStationStatus = z.object({
    /** The player's dry run: Auto Station only writes in the logs what it would do. */
    dryRun: z.boolean(),
    threats: z.array(StationThreat).max(50),
})
export type AutoStationStatus = z.infer<typeof AutoStationStatus>
