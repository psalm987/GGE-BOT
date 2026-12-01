import { OVERSEER_SERVICES, type OverseerHistoryEntry, type OverseerOffer, type OverseerServiceId, type OverseersStatus } from "@gge/contracts"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export type DurationPart = { unit: "day" | "hour" | "minute"; value: number }

export function durationParts(ms: number): DurationPart[] {
    const total = Math.max(0, Math.floor(ms / MINUTE))
    const parts: DurationPart[] = [
        { unit: "day", value: Math.floor(total / (DAY / MINUTE)) },
        { unit: "hour", value: Math.floor(total / 60) % 24 },
        { unit: "minute", value: total % 60 },
    ]
    const shown = parts.filter(part => part.value > 0).slice(0, 2)
    return shown.length ? shown : [{ unit: "minute", value: 0 }]
}

export type OverseerLeft = { kind: "running"; ms: number } | { kind: "out" } | { kind: "unknown" }

export type OverseerRow = {
    id: OverseerServiceId
    category: (typeof OVERSEER_SERVICES)[number]["category"]
    enabled: boolean
    notDue: boolean
    left: OverseerLeft
    offer: OverseerOffer | null
    last: OverseerHistoryEntry | null
}

function leftOf(read: OverseersStatus["services"][number] | undefined, now: number): OverseerLeft {
    if (read?.active === true && read.endsAt !== null && read.endsAt > now) return { kind: "running", ms: read.endsAt - now }
    if (read?.active === false || read?.active === true && read.endsAt !== null) return { kind: "out" }
    return { kind: "unknown" }
}

export function overseerRows(status: OverseersStatus | null, savedOn: (id: OverseerServiceId) => boolean, now: number): OverseerRow[] {
    return OVERSEER_SERVICES.map(({ id, category }) => {
        const read = status?.services.find(service => service.id === id)
        const last = status?.history.findLast(entry => entry.id === id) ?? null
        const left = leftOf(read, now)
        return { id, category, enabled: read?.enabled ?? savedOn(id), notDue: read?.due === false && left.kind === "running", left, offer: read?.offer ?? null, last }
    })
}

export const newestFirst = (history: readonly OverseerHistoryEntry[], count: number) => [...history].sort((a, b) => b.at - a.at).slice(0, count)

/** What was spent in the UTC day the worker last counted, or 0 once that day has ended, so the card never carries yesterday's total past midnight. */
export const spentToday = (status: OverseersStatus | null, now: number) => status && now < status.spentResetsAt ? status.spentToday : 0
