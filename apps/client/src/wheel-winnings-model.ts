import { WheelPrizeKind, type WheelWin } from "@gge/contracts"

/** The order the page lists the kinds in, the rarest first. */
const KIND_ORDER = ["relic", "equipment", "buildItem", "box", "currency", "unit", "building", "other"] as const satisfies readonly WheelPrizeKind[]

export type PrizeTile = { id: string; name: string; picture: string | undefined; wins: number; amount: number }
export type PrizeGroup = { kind: WheelPrizeKind; tiles: PrizeTile[] }

/** A troop or tool has its picture in public/item-icons, by its wodID; every other prize has it in the Store's folder. */
const pictureOf = (prize: string, prizeArt: (prize: string) => string | undefined, base: string) =>
    prize.startsWith("unit:") ? `${base}item-icons/${prize.slice("unit:".length)}.webp` : prizeArt(prize)

/**
 * The prizes by kind, the most won first. The game gives some prizes several ids under one name and picture, such as a
 * decoration of each strength; a player can't tell those apart, so they are one tile.
 */
export function prizeGroups(prizes: readonly WheelWin[], prizeArt: (prize: string) => string | undefined, base: string): PrizeGroup[] {
    const kinds = new Map(KIND_ORDER.map(kind => [kind as WheelPrizeKind, new Map<string, PrizeTile>()]))
    for (const { prize, kind, name, wins, amount } of prizes) {
        const picture = pictureOf(prize, prizeArt, base)
        const tiles = kinds.get(kind)!
        const same = `${name}|${picture}`
        const tile = tiles.get(same) ?? { id: prize, name, picture, wins: 0, amount: 0 }
        tiles.set(same, { ...tile, wins: tile.wins + wins, amount: tile.amount + amount })
    }
    return [...kinds].flatMap(([kind, tiles]) => tiles.size ? [{ kind, tiles: [...tiles.values()].sort((a, b) => b.wins - a.wins) }] : [])
}
