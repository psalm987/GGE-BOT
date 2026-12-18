import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * Fills apps/client/public/item-icons with the game's icon of every troop, tool, support tool and banner, as
 * `<wodID>.webp` shrunk to fit 64 pixels, and lists them in `_names.csv` (id, kind, English name, game asset). A file already in the folder is
 * kept, so an icon swapped by hand survives a rerun; delete a file to fetch the game's own again.
 *
 * Usage: `node tools/item-icons/fetch.mts`.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
const OUT = join(root, "apps", "client", "public", "item-icons")
const BASE = "https://empire-html5.goodgamestudios.com"
const require = createRequire(import.meta.url)
const { isUnit, itemOf, nameKeyFinder } = require(join(root, "packages", "bot-core", "gameItems.js")) as {
    isUnit: (unit: unknown) => boolean
    nameKeyFinder: (english: Record<string, string>) => (type: string) => string
    itemOf: (unit: Unit, english: Record<string, string>, nameKeyOf: (type: string) => string) => { id: number; kind: string; name: string } | null
}
const assets = require(join(root, "packages", "bot-core", "assets.json")) as Record<string, string>
const sharp = createRequire(join(root, "packages", "bot-core", "package.json"))("sharp") as (input: Buffer) => {
    resize: (w: number, h: number, o: { fit: "inside"; withoutEnlargement: boolean }) => { webp: (o: { quality: number }) => { toBuffer: () => Promise<Buffer> } }
}
const SIZE = 64
type Unit = { wodID: number; type: string; name?: string; group?: string }

async function json<T>(url: string): Promise<T> {
    const response = await fetch(url)
    if (!response.ok)
        throw new Error(`${url} answered ${response.status}`)
    return await response.json() as T
}

const version = (await (await fetch(`${BASE}/default/items/ItemsVersion.properties`)).text()).split("=").at(-1)!.trim()
const { units } = await json<{ units: Unit[] }>(`${BASE}/default/items/items_v${version}.json`)
const { languages } = await json<{ languages: Record<string, string> }>(`${BASE}/config/languages/version.json`)
const english = await json<Record<string, string>>(`${BASE}/config/languages/${languages.en}/en.json`)
const nameKeyOf = nameKeyFinder(english)

const icons = units.filter(isUnit).flatMap(unit => {
    const item = itemOf(unit, english, nameKeyOf)
    const asset = assets[`${unit.name}_${unit.group}_${unit.type}`]
    return item && asset ? [{ ...item, asset }] : []
})

mkdirSync(OUT, { recursive: true })
const csv = (value: string | number) => /[",\n]/.test(String(value)) ? `"${String(value).replaceAll("\"", "\"\"")}"` : String(value)
writeFileSync(join(OUT, "_names.csv"), ["id,kind,name,asset", ...icons.map(i => [i.id, i.kind, i.name, i.asset].map(csv).join(","))].join("\n") + "\n")

const wanted = icons.filter(icon => !existsSync(join(OUT, `${icon.id}.webp`)))
const byAsset = new Map<string, number[]>()
for (const icon of wanted)
    byAsset.set(icon.asset, [...byAsset.get(icon.asset) ?? [], icon.id])

let written = 0
const failed: string[] = []
const queue = [...byAsset]
await Promise.all(Array.from({ length: 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
        const [asset, ids] = next
        const response = await fetch(`${BASE}/default/assets/${asset}.webp`)
        if (!response.ok) {
            failed.push(`${asset} (${response.status})`)
            continue
        }
        const bytes = await sharp(Buffer.from(await response.arrayBuffer())).resize(SIZE, SIZE, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
        for (const id of ids)
            writeFileSync(join(OUT, `${id}.webp`), bytes)
        written += ids.length
    }
}))

console.log(`${icons.length} items with an icon, ${icons.length - wanted.length} kept as they were, ${written} written`)
if (failed.length)
    console.log(`not served: ${failed.join(", ")}`)
