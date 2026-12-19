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
        { packageID: "3095", costGoldToken: "25000", constructionItemID: "780", constructionItemAmount: "1" },
        { packageID: "524", packagePriceC2: "19800", constructionItemID: "20006", constructionItemAmount: "1" },
        { packageID: "3082", costGoldToken: "15000", buildingID: "2732", buildingAmount: "1" },
        { packageID: "3073", costGoldToken: "15000", buildingID: "2600", buildingAmount: "1" },
        { packageID: "2355", costGoldToken: "5250", relicEquipments: "101@90,100@105" },
        { packageID: "1877", costGoldToken: "7500", packageIDs: "1878,1879" },
        { packageID: "1878", unitID: "614", unitAmount: "5" },
        { packageID: "1879", addSilverToken: "5" },
        { packageID: "392", packagePriceC2: "15000", lootBox: "33+1" },
        { packageID: "1701", costSilverToken: "50", rewardBags: "54+1" },
        { packageID: "3076", costGoldToken: "24000", equipmentIDs: "2001", stock: "1" },
        { packageID: "3104", costSilverToken: "5000", addDecoCatalyst70: "1" },
        { packageID: "10772", costSceatToken: "500", amountMead: "480000", ignoreResourceStorageCapacity: "1" },
        { packageID: "1992", costSilverToken: "220", vipTime: "86400" },
    ],
    units: [{ wodID: 614, type: "Ladder" }, { wodID: 660, type: "RoyalBanner" }, { wodID: 34, type: "SamuraiMelee" }],
    currencies: [
        { currencyID: "100070", Name: "DecoCatalyst70", assetName: "DecoCatalyst" },
        { currencyID: "30005", Name: "LegendarySoulstone" },
        { currencyID: "6", Name: "SilverToken" },
        { currencyID: "21", Name: "ResourceVillageToken" },
        { currencyID: "31", Name: "SceatToken" },
    ],
    constructionItems: [
        { constructionItemID: "780", name: "unboostedFoodProduction", slotTypeID: "2", isPremium: "1" },
        { constructionItemID: "20006", name: "towerFarmhouse", slotTypeID: "0" },
    ],
    buildings: [
        { wodID: 2732, name: "Deco", group: "Building", type: "SnowflakeLake", buildingGroundType: "DECO" },
        { wodID: 2600, name: "InnerDistrict", group: "Building", type: "Level1", buildingGroundType: "CIVIL" },
    ],
    relicBluePrints: [{ id: "101", relicTypeID: "2" }],
    relicTypes: [{ id: "2", wearerID: "2", slotID: "2" }],
    lootBoxes: [{ lootBoxID: "33", name: "HoL8BoxLittle", rarity: "1" }],
    rewardBags: [{ bagID: "54", rareness: "4", focused: "1", focusedMaterialID: "30005", size: "2" }],
    equipments: [{ equipmentID: "2001", slotID: "5", reuseAssetOfEquipmentID: "757", duration: "48" }],
}
const LANG = {
    en: {
        cash: "Coins", gold: "Rubies", currency_name_goldToken: "Gold pieces", currency_name_silverToken: "Silver pieces", currency_name_ImperialDucat: "Imperial ducats",
        currency_name_RiftCoin: "Rift Coin", currency_name_SamuraiToken: "Samurai tokens", currency_name_ResourceVillageToken: "Village tokens",
        currency_name_KhanTablet: "Khan tablets", currency_name_XmasLTPEToken: "Wintertide charms", currency_name_sceatToken: "Sceat",
        ladder_name: "Scaling ladder", royalBanner_name: "Royal banner", SamuraiMelee_name: "Samurai",
        ci_secondary_unboostedFoodProduction_premium: "Food production build item", ci_appearance_towerFarmhouse: "Clifftop farmhouse",
        deco_SnowflakeLake_name: "Snowflake lake", InnerDistrict_name: "Relic inner district", relicequip_slot2_name_undefined: "Undefined weapon",
        equipmentPackageName_2355: "Commander weapon", equipmentPackageName_1877: "Treasures of the elephant cult",
        mysteryBox_boxName_HoL8BoxLittle_1: "Small dragon chest", ciMaterialSack_medium_focused: "Regular {0} material sack",
        currency_name_LegendarySoulstone: "Soul stone", equipment_unique_757: "Sundial of the cunning", currency_name_DecoCatalyst: "Decoration catalyst",
        mead: "Mead", dialog_VipScreen_vipTime: "VIP time",
    },
    it: {
        cash: "Monete", currency_name_silverToken: "Pezzi d'argento", ladder_name: "Scala",
        ciMaterialSack_medium_focused: "Sacco di materiali {0} normale", currency_name_LegendarySoulstone: "Pietra dell'anima",
    },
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
        coins: "Coins", rubies: "Rubies", goldToken: "Gold pieces", silverToken: "Silver pieces", sceatToken: "Sceat", samuraiToken: "Samurai tokens", riftCoin: "Rift Coin", khanTablet: "Khan tablets", xmasLTPEToken: "Wintertide charms",
    })
})

test("every priced package is named by its unit or by the one currency it gives, as any of them can be on a tab", async () => {
    expect(await named("package")).toMatchObject({
        28: "Scaling ladder", 275: "Royal banner", 3021: "Silver pieces", 3307: "Village tokens", 430: "Samurai", 4002: "Scaling ladder", 9000: "Scaling ladder", 9001: "Sceat",
    })
})

test("a package of any other kind is named as the game's shop names it", async () => {
    expect(await named("package")).toMatchObject({
        3095: "Food production build item", 524: "Clifftop farmhouse", 3082: "Snowflake lake", 3073: "Relic inner district",
        2355: "Commander weapon", 1877: "Treasures of the elephant cult", 392: "Small dragon chest", 1701: "Regular Soul stone material sack",
        3076: "Sundial of the cunning", 3104: "Decoration catalyst", 10772: "Mead", 1992: "VIP time",
    })
})

test("a name that holds another name fills it in each language", async () => {
    const bag = (await readStoreNames(dataDir)).find(row => row.kind === "package" && row.key === "1701")
    expect(bag?.names).toEqual({ en: "Regular Soul stone material sack", it: "Sacco di materiali Pietra dell'anima normale" })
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
