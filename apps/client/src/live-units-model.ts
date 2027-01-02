import { UNIT_GROUPS, type AccountCastle, type CastleUnits, type ReadBackCastle, type UnitCount, type UnitGroup } from "@gge/contracts"

/** Where a castle's units can be, in the order the screen lists them. */
export const UNIT_PLACES = ["home", "travelling", "wounded"] as const
export type UnitPlace = (typeof UNIT_PLACES)[number]
export type UnitRow = { group: UnitGroup; total: number; units: UnitCount[] }
/** The units in one place, by what they do, leaving out a group with none. */
export type PlaceUnits = { soldiers: number; tools: number; groups: UnitRow[] }
/** Null for a place the bot hasn't read, which is not the same as nobody there. */
export type UnitsByPlace = Record<UnitPlace, PlaceUnits | null>
export type CastleRow = { key: string; kingdom: number; id: number; castle: AccountCastle | null; units: UnitsByPlace }

const isTools = (group: UnitGroup) => group === "defenceTools" || group === "attackTools"
const sum = (units: { amount: number }[]) => units.reduce((total, { amount }) => total + amount, 0)

function addUp(lists: Partial<CastleUnits>[]): PlaceUnits {
    const groups = UNIT_GROUPS.flatMap((group): UnitRow[] => {
        const byKind = new Map<number, number>()
        for (const { wodID, amount } of lists.flatMap(list => list[group] ?? []))
            byKind.set(wodID, (byKind.get(wodID) ?? 0) + amount)
        const units = [...byKind].map(([wodID, amount]) => ({ wodID, amount })).sort((a, b) => b.amount - a.amount)
        return units.length ? [{ group, total: sum(units), units }] : []
    })
    const totalOf = (tools: boolean) => groups.filter(row => isTools(row.group) === tools).reduce((total, row) => total + row.total, 0)
    return { soldiers: totalOf(false), tools: totalOf(true), groups }
}

/** The units of `castles` added up by place. A place is null when the bot has read it for none of them. */
export function unitsByPlace(castles: readonly ReadBackCastle[]): UnitsByPlace {
    const placeOf = (pick: (castle: ReadBackCastle) => Partial<CastleUnits> | null) => {
        const read = castles.map(pick).filter(units => units !== null)
        return read.length ? addUp(read) : null
    }
    return { home: placeOf(c => c.units), travelling: placeOf(c => c.travelling), wounded: placeOf(c => c.wounded) }
}

/** One row a castle, kingdoms in the game's order, under the name the bot found for it. */
export const castleRows = (listed: readonly ReadBackCastle[], castles: readonly AccountCastle[]): CastleRow[] =>
    listed.map(read => ({
        key: `${read.kingdom}:${read.id}`, kingdom: read.kingdom, id: read.id,
        castle: castles.find(c => c.kingdom === read.kingdom && c.id === read.id) ?? null,
        units: unitsByPlace([read]),
    })).sort((a, b) => a.kingdom - b.kingdom)

export const soldiersIn = (units: UnitsByPlace) => UNIT_PLACES.reduce((total, place) => total + (units[place]?.soldiers ?? 0), 0)
