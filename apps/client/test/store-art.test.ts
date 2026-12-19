import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import { artIndex } from "../src/store/store-art.ts"
import shops from "../../../packages/bot-core/test/fixtures/protocol/sei-shops-20261219.json"

const folder = join(import.meta.dirname, "..", "public", "store-art")
const index = artIndex(JSON.parse(readFileSync(join(folder, "_map.json"), "utf8")), "/")

test("every picture the map names is a file in the app's own folder", () => {
    const map = JSON.parse(readFileSync(join(folder, "_map.json"), "utf8")) as { packages: Record<string, number[]>; currencies: Record<string, string> }
    for (const file of [...Object.keys(map.packages), ...Object.values(map.currencies)])
        expect(existsSync(join(folder, `${file}.webp`)), file).toBe(true)
})

test("a package and a currency map to their picture, and anything else to none", () => {
    expect(index.packageArt(392)).toBe("/store-art/Collectable_BG_rarity_1__Collectable_HoL8BoxLittle.webp")
    expect(index.currencyArt("sceatToken")).toBe("/store-art/Collectable_Currency_SceatToken.webp")
    expect(index.packageArt(999_999_999)).toBeUndefined()
    expect(index.currencyArt("coins")).toBeUndefined()
})

test("the 2026-12-19 lists have a picture for each package but the one the items lack and the 34 the game draws from parts", () => {
    const missing = (event: number) => shops.sei.find(entry => entry.EID === event)!.PIDS.split(",").map(Number).filter(pid => !index.packageArt(pid))
    expect(missing(27)).toEqual([479])
    expect(missing(116)).toHaveLength(34)
})

test("every tab currency of those lists has its picture", () => {
    for (const currency of ["sceatToken", "goldToken", "silverToken", "xmasLTPEToken", "dragonriderLTPEToken"])
        expect(index.currencyArt(currency), currency).toBeDefined()
})
