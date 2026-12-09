import * as z from "zod"
import { LocaleCode } from "./schemas.ts"
import { StoreCurrency } from "./store.ts"

/**
 * One of the game's texts the Store shows, as the runner publishes it: a currency by its key in the worker's
 * `resources`, or a package by its id. `nameKey` is the game's own language-file key, `name` its English text, and
 * `names` its text in each app locale the game has a language file for.
 */
export const PublishedStoreName = z.object({
    kind: z.enum(["currency", "package"]),
    key: z.string().min(1),
    nameKey: z.string(),
    name: z.string(),
    names: z.partialRecord(LocaleCode, z.string()),
})
export type PublishedStoreName = z.infer<typeof PublishedStoreName>

/**
 * The Store's names in one locale, in English where the game has no text in it. Only the packages the game's texts
 * name are here: the ones that hold a unit or give one currency. The page names any other package itself.
 */
export const StoreNames = z.object({
    currencies: z.array(z.object({ currency: StoreCurrency, name: z.string() })),
    packages: z.array(z.object({ pid: z.number().int().positive(), name: z.string() })),
})
export type StoreNames = z.infer<typeof StoreNames>
