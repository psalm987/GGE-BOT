import type { RiftLevel, RiftStatus } from "@gge/contracts"

/**
 * Where the player stands on one level of the boss's ladder. Points count on the current level only, so the levels below
 * it have no state (the card can't tell whether their rewards were earned) and the levels above it are not yet.
 */
export type RiftYou = "reached" | "current" | "notYet" | null

export type RiftRow = RiftLevel & { you: RiftYou }

export function youOn(row: RiftLevel, status: Pick<RiftStatus, "level" | "points">): RiftYou {
    if (status.level === null || row.level < status.level) return null
    if (row.level > status.level) return "notYet"
    return status.points >= row.minPoints ? "reached" : "current"
}

export const riftRows = (status: RiftStatus): RiftRow[] => status.levels.map(row => ({ ...row, you: youOn(row, status) }))

export const pointsShare = (status: Pick<RiftStatus, "points" | "needed">): number | null =>
    status.needed ? Math.min(100, Math.round(status.points / status.needed * 100)) : null

export const bossNameKey = (bossId: number) => `riftBoss_${bossId}`
