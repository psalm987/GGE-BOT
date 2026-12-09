import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, beforeAll, expect, inject, test } from "vitest"
import { STORE_CURRENCIES } from "@gge/contracts"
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
    ],
    events: [{ eventID: "80", packageIDs: "3307+3308" }],
    units: [{ wodID: 614, type: "Ladder" }, { wodID: 660, type: "RoyalBanner" }, { wodID: 34, type: "SamuraiMelee" }],
}
const LANG = {
    en: {
        cash: "Coins", gold: "Rubies", currency_name_goldToken: "Gold pieces", currency_name_silverToken: "Silver pieces", currency_name_ImperialDucat: "Imperial ducats",
        currency_name_RiftCoin: "Rift Coin", currency_name_SamuraiToken: "Samurai tokens", currency_name_ResourceVillageToken: "Village tokens",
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

test("every Store currency is named by the game's text, whatever case its key has", async () => {
    expect(await named("currency")).toEqual({
        coins: "Coins", rubies: "Rubies", goldToken: "Gold pieces", silverToken: "Silver pieces", imperialDucat: "Imperial ducats", riftCoin: "Rift Coin", samuraiToken: "Samurai tokens",
    })
    expect(Object.keys(await named("currency")).sort()).toEqual([...STORE_CURRENCIES].sort())
})

test("a package a tab can list is named by its unit or by the one currency it gives", async () => {
    expect(await named("package")).toEqual({ 28: "Scaling ladder", 275: "Royal banner", 3021: "Silver pieces", 3307: "Village tokens", 4002: "Scaling ladder" })
})

test("a package no tab can list is left out: off the captured gold list, off the Samurai event's row, or priced in a currency no tab takes", async () => {
    const packages = await named("package")
    expect(packages).not.toHaveProperty("2471")
    expect(packages).not.toHaveProperty("430")
    expect(packages).not.toHaveProperty("9000")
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
