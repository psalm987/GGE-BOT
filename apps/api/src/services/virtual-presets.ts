import type * as z from "zod"
import { and, asc, eq } from "drizzle-orm"
import { gameAccounts, pluginSettings, users, virtualPresets, type Db } from "@gge/db"
import {
    CreateVirtualPreset, MAX_VIRTUAL_PRESETS, ManualPlan, UpdateVirtualPreset,
    type VirtualPreset,
} from "@gge/contracts"
import { isUniqueViolation } from "../context.ts"
import { fail } from "../errors.ts"

/** The stored plan is read back through `ManualPlan`, never trusted: a row that no longer parses is a server fault, not a player's plan. */
export const toVirtualPreset = (row: typeof virtualPresets.$inferSelect): VirtualPreset => ({ ...row, plan: ManualPlan.parse(row.plan) })

const duplicate = (error: unknown) => {
    if (isUniqueViolation(error, "virtual_presets_owner_name"))
        throw fail("CONFLICT", "VIRTUAL_PRESET_DUPLICATE")
    throw error
}

const ownedPreset = (ownerId: string, id: string) => and(eq(virtualPresets.id, id), eq(virtualPresets.ownerId, ownerId))

export async function listVirtualPresets(db: Db, ownerId: string) {
    const rows = await db.select().from(virtualPresets).where(eq(virtualPresets.ownerId, ownerId)).orderBy(asc(virtualPresets.createdAt), asc(virtualPresets.id))
    return rows.map(toVirtualPreset)
}

/** A player past the limit, as one can be from before presets were shared, keeps every preset but adds none until under it. */
export async function createVirtualPreset(db: Db, ownerId: string, input: z.infer<typeof CreateVirtualPreset>) {
    const row = await db.transaction(async tx => {
        // The player's row is the lock, so two creates at the limit take turns instead of both counting one short.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).for("no key update")
        const kept = await tx.$count(virtualPresets, eq(virtualPresets.ownerId, ownerId))
        if (kept >= MAX_VIRTUAL_PRESETS)
            throw fail("FORBIDDEN", "VIRTUAL_PRESET_LIMIT", { max: MAX_VIRTUAL_PRESETS })
        const [created] = await tx.insert(virtualPresets).values({ ownerId, name: input.name, plan: input.plan }).returning()
        return created!
    }).catch(duplicate)
    return toVirtualPreset(row)
}

export async function updateVirtualPreset(db: Db, ownerId: string, input: z.infer<typeof UpdateVirtualPreset>) {
    const [row] = await db.update(virtualPresets).set({ name: input.name, plan: input.plan, updatedAt: new Date() })
        .where(ownedPreset(ownerId, input.id)).returning().catch(duplicate)
    if (!row)
        throw fail("NOT_FOUND", "VIRTUAL_PRESET_NOT_FOUND")
    return toVirtualPreset(row)
}

const sends = (options: unknown, presetId: string) => Object.values(options as Record<string, unknown>).some(value =>
    typeof value === "object" && value !== null && (value as { kind?: unknown }).kind === "virtual" && (value as { presetId?: unknown }).presetId === presetId)

/** Refused with VIRTUAL_PRESET_IN_USE while any plugin of any of the player's accounts stores this preset as its waves, so no plugin is left naming a preset that is gone. */
export async function removeVirtualPreset(db: Db, ownerId: string, id: string) {
    await db.transaction(async tx => {
        const [preset] = await tx.select({ id: virtualPresets.id }).from(virtualPresets).where(ownedPreset(ownerId, id)).for("update")
        if (!preset)
            throw fail("NOT_FOUND", "VIRTUAL_PRESET_NOT_FOUND")
        const settings = await tx.select({ account: gameAccounts.name, plugin: pluginSettings.pluginKey, options: pluginSettings.options })
            .from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
            .where(eq(gameAccounts.ownerId, ownerId)).orderBy(asc(gameAccounts.name), asc(pluginSettings.pluginKey))
        const sender = settings.find(row => sends(row.options, id))
        if (sender)
            throw fail("CONFLICT", "VIRTUAL_PRESET_IN_USE", { account: sender.account, plugin: sender.plugin })
        await tx.delete(virtualPresets).where(eq(virtualPresets.id, id))
    })
}
