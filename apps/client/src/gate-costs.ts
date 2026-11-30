import type { PublicAccount } from "@gge/contracts"
import type { OptionValues } from "./plugin-values.ts"

/** Auto Station never opens gates in Berimond, so its castles are left off the list. */
const BERIMOND = 10
/** The gate length of each `stationGateFallback` choice: off, 6 hours or 12 hours. */
const LENGTHS = [null, "sixHours", "twelveHours"] as const

export type GateLength = NonNullable<(typeof LENGTHS)[number]>
/**
 * Why Auto Station would keep a castle's gates shut at the chosen length even when its troops can't get home: the
 * open-gate count is unknown, one opening costs more than the cap, or more rubies than the bot knows the player has.
 */
export type GateStays = "unknown" | "overCap" | "short"
export type GateCastle = { key: string; name: string; count: number | null; sixHours: number | null; twelveHours: number | null; stays: GateStays | null }
export type GateView = { length: GateLength | null; cap: number; rubies: number | null; castles: GateCastle[] }

/** What the gates of each castle cost now, from the bot's last report and the Auto Station settings on screen. */
export function gateView(status: PublicAccount["status"], options: OptionValues): GateView {
    const length = LENGTHS[Number(options.stationGateFallback)] ?? null
    const cap = Number(options.stationGateMaxRubies)
    const rubies = status?.resources?.gold ?? null
    const listed = status?.readBack?.castles ?? []
    const castles = (status?.castles ?? []).filter(castle => castle.kingdom !== BERIMOND).map(castle => {
        const gate = listed.find(c => c.kingdom === castle.kingdom && c.id === castle.id)?.openGate ?? null
        const stays: GateStays | null = !length ? null : !gate ? "unknown"
            : gate[length] > cap ? "overCap" : rubies === null || gate[length] > rubies ? "short" : null
        return { key: `${castle.kingdom}:${castle.id}`, name: castle.name, count: gate?.count ?? null, sixHours: gate?.sixHours ?? null, twelveHours: gate?.twelveHours ?? null, stays }
    })
    return { length, cap, rubies, castles }
}
