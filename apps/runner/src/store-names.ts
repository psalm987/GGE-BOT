import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import type { PublishedStoreName } from "@gge/contracts"
import { storeNames, type Db } from "@gge/db"
import { readLanguages } from "./game-items.ts"

const require = createRequire(import.meta.url)
type NameKey = Pick<PublishedStoreName, "kind" | "key" | "nameKey"> & { params: string[] }
const { storeNameKeys, STORE_NAME_TABLES } = require("@gge/bot-core/storeNames.js") as {
    storeNameKeys: (items: Record<string, unknown[]>, english: Record<string, string>) => NameKey[]
    STORE_NAME_TABLES: string[]
}

/** The rows of the game's item file `name` in `dataDir`, or none when it is missing or no list. */
export const rowsOf = (dataDir: string, name: string) =>
    readFile(path.join(dataDir, "items", `${name}.json`), "utf8").then(text => JSON.parse(text) as unknown, () => undefined).then(rows => Array.isArray(rows) ? rows as unknown[] : [])

/** The text of `nameKey` in `strings` with `{0}`, `{1}`… filled by the texts of `params`, in English where `strings` lacks one. */
const textOf = (strings: Record<string, string>, english: Record<string, string>, { nameKey, params }: NameKey) =>
    strings[nameKey]!.replace(/\{(\d+)\}/g, (slot, index: string) => {
        const param = params[Number(index)]
        return param === undefined ? slot : strings[param] ?? english[param] ?? slot
    })

/** The Store's currency and package names from the game's files in `dataDir`, with the text in every app locale the game has. */
export async function readStoreNames(dataDir: string): Promise<PublishedStoreName[]> {
    const items = Object.fromEntries(await Promise.all(STORE_NAME_TABLES.map(async name => [name, await rowsOf(dataDir, name)] as const)))
    const languages = await readLanguages(dataDir)
    const english = languages.en ?? {}
    return storeNameKeys(items, english).map(({ params, ...row }) => ({
        ...row,
        name: textOf(english, english, { ...row, params }),
        names: Object.fromEntries(Object.entries(languages).flatMap(([locale, strings]) =>
            typeof strings?.[row.nameKey] === "string" ? [[locale, textOf(strings, english, { ...row, params })]] : [])),
    }))
}

/** Replaces the published names with `names`. */
export async function publishStoreNames(db: Db, names: PublishedStoreName[]) {
    await db.transaction(async tx => {
        await tx.delete(storeNames)
        if (names.length)
            await tx.insert(storeNames).values(names)
    })
}
