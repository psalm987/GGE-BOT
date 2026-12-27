import { useQuery } from "@tanstack/react-query"
import type { IconId, StoreCurrency } from "@gge/contracts"
import { iconOfCurrency } from "./store-model.ts"

/**
 * The game's pictures of Store packages and currencies, as tools/store-art/fetch.mts writes them to public/store-art:
 * `_map.json` lists the package ids each file shows, and the file of each currency key and of each wheel prize id.
 */
type ArtMap = { packages?: Record<string, number[]>; currencies?: Record<string, string>; prizes?: Record<string, string> }

export type ArtIndex = { packageArt: (pid: number) => string | undefined; currencyArt: (currency: string) => string | undefined; prizeArt: (prize: string) => string | undefined }

/** The picture URLs of `map`, under `base`, the app's base URL. */
export function artIndex(map: ArtMap, base: string): ArtIndex {
    const pathOf = (file: string) => `${base}store-art/${file}.webp`
    const byPackage = new Map(Object.entries(map.packages ?? {}).flatMap(([file, pids]) => pids.map(pid => [pid, pathOf(file)] as const)))
    const byCurrency = new Map(Object.entries(map.currencies ?? {}).map(([currency, file]) => [currency, pathOf(file)]))
    const byPrize = new Map(Object.entries(map.prizes ?? {}).map(([prize, file]) => [prize, pathOf(file)]))
    return { packageArt: pid => byPackage.get(pid), currencyArt: currency => byCurrency.get(currency), prizeArt: prize => byPrize.get(prize) }
}

const NO_ART: ArtIndex = { packageArt: () => undefined, currencyArt: () => undefined, prizeArt: () => undefined }

/** The art index, or none while it loads or when the folder has no map: the Store then shows its glyphs. */
export function useStoreArt(): ArtIndex {
    const base = import.meta.env.BASE_URL
    const { data } = useQuery({
        queryKey: ["store-art"],
        queryFn: async () => artIndex(await fetch(`${base}store-art/_map.json`).then(response => response.ok ? response.json() as Promise<ArtMap> : {}), base),
        staleTime: Infinity,
        retry: false,
    })
    return data ?? NO_ART
}

/** How a currency is drawn: the game's picture when there is one, and the glyph to show without it. */
export type CurrencyLook = { icon: IconId; picture?: string }

export const lookOfCurrency = (currency: StoreCurrency | undefined, art: ArtIndex): CurrencyLook =>
    ({ icon: iconOfCurrency(currency), picture: currency ? art.currencyArt(currency) : undefined })
