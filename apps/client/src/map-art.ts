import type { MarchKind, MarchPlace } from "@gge/contracts"
import type { MarchStyle } from "./live-map-model.ts"

/** A kind of place on the map: its picture's file name in public/map-art, null while there is none, and its name's key under `liveMap.place`. */
type PlaceKind = { art: string | null; name: string }

const GROUNDS = new Set([0, 1, 2, 3, 4, 10])
const CASTLES = new Set([0, 1, 2, 3])
const castle = (kingdom: number): PlaceKind => ({ art: `castle-${CASTLES.has(kingdom) ? kingdom : 0}`, name: "castle" })

/** What each of the game's area types is (packages/bot-core/areaTypes.js). Towers and fortresses differ by kingdom. */
const PLACES: Record<number, PlaceKind | ((kingdom: number) => PlaceKind | undefined)> = {
    1: castle,
    2: kingdom => CASTLES.has(kingdom) ? { art: `tower-${kingdom}`, name: `tower${kingdom}` } : undefined,
    3: { art: "capital", name: "capital" },
    4: { art: "outpost", name: "outpost" },
    11: kingdom => kingdom >= 1 && kingdom <= 3 ? { art: `fortress-${kingdom}`, name: `fortress${kingdom}` } : undefined,
    12: castle,
    15: { art: null, name: "camp" },
    17: { art: null, name: "watchtower" },
    21: { art: "foreign-castle", name: "foreignCastle" },
    22: { art: "metropolis", name: "metropolis" },
    24: { art: "resource-island", name: "resourceIsland" },
    25: { art: "storm-fort", name: "stormFort" },
    27: { art: "nomad-camp", name: "nomadCamp" },
    29: { art: "samurai-camp", name: "samuraiCamp" },
    30: { art: null, name: "camp" },
    34: { art: "bloodcrow-castle", name: "bloodcrowCastle" },
    35: { art: "khan-camp", name: "khanCamp" },
    37: { art: "daimyo-castle", name: "daimyoCastle" },
    43: { art: "rift-portal", name: "riftPortal" },
}

export function placeKind(type: number, kingdom: number): PlaceKind | undefined {
    const kind = PLACES[type]
    return typeof kind === "function" ? kind(kingdom) : kind
}

const file = (name: string) => `/map-art/${name}.webp`

export const groundArt = (kingdom: number) => file(`ground-${GROUNDS.has(kingdom) ? kingdom : 0}`)

export function placeArt(type: number, kingdom: number): string | null {
    const art = placeKind(type, kingdom)?.art
    return art ? file(art) : null
}

/** The figure that walks a march's line. */
export function marchArt(style: MarchStyle, kind: MarchKind): string {
    if (style === "spy") return file("spy")
    if (kind === "market") return file("cart")
    return file(style === "incoming" || style === "raid" || style === "allyAttacked" ? "enemy" : "army")
}

/** What a place is called: its own name, else what kind of place it is, else nothing but its coordinates. */
export const placeName = ({ name, type }: Pick<MarchPlace, "name" | "type">, kingdom: number, t: (key: string) => string): string | null => {
    const kind = placeKind(type, kingdom)
    return name ?? (kind ? t(`liveMap.place.${kind.name}`) : null)
}
