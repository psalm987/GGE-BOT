import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import type { PublishedStoreName } from "@gge/contracts"
import { storeNames, type Db } from "@gge/db"
import { readLanguages } from "./game-items.ts"

const require = createRequire(import.meta.url)
const { storeNameKeys } = require("@gge/bot-core/storeNames.js") as {
    storeNameKeys: (items: Record<"packages" | "events" | "units", unknown[]>, english: Record<string, string>) => Pick<PublishedStoreName, "kind" | "key" | "nameKey">[]
}

const rowsOf = (dataDir: string, name: string) =>
    readFile(path.join(dataDir, "items", `${name}.json`), "utf8").then(text => JSON.parse(text) as unknown, () => undefined).then(rows => Array.isArray(rows) ? rows as unknown[] : [])

/** The Store's currency and package names from the game's files in `dataDir`, with the text in every app locale the game has. */
export async function readStoreNames(dataDir: string): Promise<PublishedStoreName[]> {
    const items = { packages: await rowsOf(dataDir, "packages"), events: await rowsOf(dataDir, "events"), units: await rowsOf(dataDir, "units") }
    const languages = await readLanguages(dataDir)
    const english = languages.en ?? {}
    return storeNameKeys(items, english).map(row => ({
        ...row,
        name: english[row.nameKey]!,
        names: Object.fromEntries(Object.entries(languages).flatMap(([locale, strings]) => typeof strings?.[row.nameKey] === "string" ? [[locale, strings[row.nameKey]]] : [])),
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
