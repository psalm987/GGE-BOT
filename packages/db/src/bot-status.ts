import { ACTIONS_KEPT, AccountCastle, AutoStationStatus, BladeCoastStatus, FeedAction, GamePreset, OverseersStatus, PluginStates, ReadBack, RiftStatus, SessionGains, storeBalancesIn, type PublicAccount } from "@gge/contracts"
import type { botStatus } from "./schema.ts"

const figure = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null

/** The figures in a worker's last report, which names the aquamarine figure `aquamarin_name`. null when the row has no report. */
function figuresOf(resources: unknown): NonNullable<PublicAccount["status"]>["resources"] {
    if (!resources || typeof resources !== "object")
        return null
    const report = resources as Record<string, unknown>
    const reportedAt = typeof report.reportedAt === "string" ? new Date(report.reportedAt) : null
    return {
        food: figure(report.food), mead: figure(report.mead), cash: figure(report.cash), gold: figure(report.gold),
        aquamarine: figure(report.aquamarin_name), attackDailyCount: figure(report.attackDailyCount),
        reportedAt: reportedAt && !Number.isNaN(reportedAt.getTime()) ? reportedAt : null,
    }
}

/** The feed entries this build can parse, up to ACTIONS_KEPT; it skips the rest, such as kinds from a newer runner. */
function actionsOf(actions: unknown): FeedAction[] {
    if (!Array.isArray(actions))
        return []
    return actions.flatMap(entry => {
        const action = FeedAction.safeParse(entry)
        return action.success ? [action.data] : []
    }).slice(0, ACTIONS_KEPT)
}

/**
 * A bot_status row as the API and the realtime events show it. Castles, in-game presets and the read-back snapshot live
 * in the worker's last resources report; the session and the feed are the runner's own.
 */
export function publicStatus(row: Pick<typeof botStatus.$inferSelect, "actualState" | "heartbeatAt" | "lastError" | "bannedUntil" | "pluginStates" | "resources" | "session" | "actions">): NonNullable<PublicAccount["status"]> {
    const castles = AccountCastle.array().safeParse((row.resources as { castles?: unknown } | null)?.castles)
    const pluginStates = PluginStates.safeParse(row.pluginStates)
    const commanders = (row.resources as { commanders?: unknown } | null)?.commanders
    const gamePresets = GamePreset.array().safeParse((row.resources as { gamePresets?: unknown } | null)?.gamePresets)
    const readBack = ReadBack.safeParse((row.resources as { readBack?: unknown } | null)?.readBack)
    const bladeCoast = BladeCoastStatus.safeParse((row.resources as { bladeCoast?: unknown } | null)?.bladeCoast)
    const overseers = OverseersStatus.safeParse((row.resources as { overseers?: unknown } | null)?.overseers)
    const autoStation = AutoStationStatus.safeParse((row.resources as { autoStation?: unknown } | null)?.autoStation)
    const rift = RiftStatus.safeParse((row.resources as { rift?: unknown } | null)?.rift)
    const session = SessionGains.safeParse(row.session)
    return {
        actualState: row.actualState, heartbeatAt: row.heartbeatAt, lastError: row.lastError, bannedUntil: row.bannedUntil,
        pluginStates: pluginStates.success ? pluginStates.data : {},
        castles: castles.success ? castles.data : [],
        commanders: typeof commanders === "number" && Number.isInteger(commanders) && commanders >= 0 ? commanders : null,
        gamePresets: gamePresets.success ? gamePresets.data : [],
        resources: figuresOf(row.resources),
        storeBalances: storeBalancesIn(row.resources),
        readBack: readBack.success ? readBack.data : null,
        bladeCoast: bladeCoast.success ? bladeCoast.data : null,
        overseers: overseers.success ? overseers.data : null,
        rift: rift.success ? rift.data : null,
        autoStation: autoStation.success ? autoStation.data : null,
        session: session.success ? session.data : null,
        actions: actionsOf(row.actions),
    }
}
