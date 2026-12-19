import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { createDb, storeNames, type Db } from "@gge/db"
import { publishStoreNames, readStoreNames } from "../src/store-names.ts"

const ITEMS = {
    packages: [
        { packageID: "28", unitID: "614", unitAmount: "1", packagePriceC1: "220" },
        { packageID: "275", unitID: "660", packagePriceC2: "90" },
        { packageID: "3021", costGoldToken: "1", addSilverToken: "2" },
        { packageID: "2471", costGoldToken: "75000", buildingID: "1989" },
        { packageID: "3307", costSamuraiToken: "100", addResourceVillageToken: "1" },
        { packageID: "3308", costSamuraiToken: "250", equipmentIDs: "7" },
        { packageID: "430", costSamuraiToken: "45", unitID: "34" },
        { packageID: "4002", costRiftCoin: "20", unitID: "614" },
        { packageID: "9000", costKhanTablet: "5", unitID: "614" },
        { packageID: "9001", costXmasLTPEToken: "30", addSceatToken: "50" },
        { packageID: "9002", unitID: "614", unitAmount: "1" },
    ],
    units: [{ wodID: 614, type: "Ladder" }, { wodID: 660, type: "RoyalBanner" }, { wodID: 34, type: "SamuraiMelee" }],
}
const LANG = {
    en: {
        cash: "Coins", gold: "Rubies", currency_name_goldToken: "Gold pieces", currency_name_silverToken: "Silver pieces", currency_name_ImperialDucat: "Imperial ducats",
        currency_name_RiftCoin: "Rift Coin", currency_name_SamuraiToken: "Samurai tokens", currency_name_ResourceVillageToken: "Village tokens",
        currency_name_KhanTablet: "Khan tablets", currency_name_XmasLTPEToken: "Wintertide charms", currency_name_sceatToken: "Sceat",
        ladder_name: "Scaling ladder", royalBanner_name: "Royal banner", SamuraiMelee_name: "Samurai",
    },
    it: { cash: "Monete", currency_name_silverToken: "Pezzi d'argento", ladder_name: "Scala" },
}

let dataDir: string
let db: Db
beforeAll(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), "gge-store-names-"))
    await mkdir(path.join(dataDir, "items"))
    await mkdir(path.join(dataDir, "lang"))
    for (const [name, rows] of Object.entries(ITEMS))
        await writeFile(path.join(dataDir, "items", `${name}.json`), JSON.stringify(rows))
    for (const [language, strings] of Object.entries(LANG))
        await writeFile(path.join(dataDir, "lang", `${language}.json`), JSON.stringify(strings))
    db = createDb(inject("databaseUrl"))
})
afterAll(async () => {
    await db.$pool.end()
    await rm(dataDir, { recursive: true, force: true })
})

const named = async (kind: string) => Object.fromEntries((await readStoreNames(dataDir)).filter(row => row.kind === kind).map(row => [row.key, row.name]))

test("every currency a package is priced in is named by the game's text, whatever case its key has", async () => {
    expect(await named("currency")).toEqual({
        coins: "Coins", rubies: "Rubies", goldToken: "Gold pieces", samuraiToken: "Samurai tokens", riftCoin: "Rift Coin", khanTablet: "Khan tablets", xmasLTPEToken: "Wintertide charms",
    })
})

test("every priced package is named by its unit or by the one currency it gives, as any of them can be on a tab", async () => {
    expect(await named("package")).toEqual({
        28: "Scaling ladder", 275: "Royal banner", 3021: "Silver pieces", 3307: "Village tokens", 430: "Samurai", 4002: "Scaling ladder", 9000: "Scaling ladder", 9001: "Sceat",
    })
})

test("a package no shop can sell, one with no price, is left out", async () => {
    expect(await named("package")).not.toHaveProperty("9002")
})

test("a listable package the game's texts don't name is left out", async () => {
    expect(await named("package")).not.toHaveProperty("3308")
})

test("a name carries its text in each language that has it", async () => {
    const byKey = new Map((await readStoreNames(dataDir)).map(row => [`${row.kind}:${row.key}`, row]))
    expect(byKey.get("currency:coins")).toMatchObject({ nameKey: "cash", names: { en: "Coins", it: "Monete" } })
    expect(byKey.get("package:28")).toMatchObject({ nameKey: "ladder_name", names: { en: "Scaling ladder", it: "Scala" } })
    expect(byKey.get("package:275")?.names).toEqual({ en: "Royal banner" })
})

test("publishing replaces what was published before", async () => {
    const names = await readStoreNames(dataDir)
    await publishStoreNames(db, [...names, { kind: "package", key: "1", nameKey: "gone_name", name: "Gone", names: {} }])
    await publishStoreNames(db, names)
    await publishStoreNames(db, names)
    const rows = await db.select().from(storeNames)
    expect(rows.map(row => `${row.kind}:${row.key}`).sort()).toEqual(names.map(row => `${row.kind}:${row.key}`).sort())
})
