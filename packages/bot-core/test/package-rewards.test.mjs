import { createRequire } from "node:module"
import { expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { gameTables, packageLayers, currencyAsset } = require("../packageRewards.js")

const tables = gameTables({
    packages: [
        { packageID: "1878", unitID: "614", unitAmount: "5" },
        { packageID: "1879", addSilverToken: "5" },
        { packageID: "1880", equipmentIDs: "2001" },
    ],
    units: [{ wodID: 614, name: "Elitetool", group: "Unit", type: "ChampionBanner" }],
    currencies: [{ currencyID: "6", Name: "SilverToken" }, { currencyID: "100070", Name: "DecoCatalyst70", assetName: "DecoCatalyst" }],
    buildings: [{ wodID: 2732, name: "Deco", group: "Building", type: "SnowflakeLake", buildingGroundType: "DECO" }],
    constructionItems: [{ constructionItemID: "780", name: "unboostedFoodProduction", slotTypeID: "2" }],
    equipments: [{ equipmentID: "2001", slotID: "5", reuseAssetOfEquipmentID: "757", duration: "48" }, { equipmentID: "711", slotID: "5" }],
    lootBoxes: [{ lootBoxID: "33", name: "HoL8BoxLittle", rarity: "1" }],
    rewardBags: [{ bagID: "54", rareness: "4", size: "2" }],
})
const ASSETS = new Set([
    "Collectable_Currency_SilverToken", "Collectable_Currency_DecoCatalyst", "Elitetool_Unit_ChampionBanner", "Deco_Building_SnowflakeLake",
    "ConstructionItem_UnboostedFoodProduction", "Item_Unique_757", "Item_Unique_711", "Collectable_BG_rarity_1", "Collectable_HoL8BoxLittle", "Package1877",
])
const layersOf = pack => packageLayers(pack, tables, asset => ASSETS.has(asset))

test("a card with one reward shows that reward's picture", () => {
    expect(layersOf({ packageID: "1", unitID: "614", unitAmount: "1" })).toEqual(["Elitetool_Unit_ChampionBanner"])
    expect(layersOf({ packageID: "2", addDecoCatalyst70: "1" })).toEqual(["Collectable_Currency_DecoCatalyst"])
    expect(layersOf({ packageID: "3", buildingID: "2732" })).toEqual(["Deco_Building_SnowflakeLake"])
    expect(layersOf({ packageID: "4", constructionItemID: "780" })).toEqual(["ConstructionItem_UnboostedFoodProduction"])
    expect(layersOf({ packageID: "5", equipmentIDs: "2001" })).toEqual(["Item_Unique_757"])
    expect(layersOf({ packageID: "6", equipmentIDs: "711", equipmentAmount: "1" })).toEqual(["Item_Unique_711"])
})

test("a loot box sits on the background of its rarity", () => {
    expect(layersOf({ packageID: "392", lootBox: "33+1" })).toEqual(["Collectable_BG_rarity_1", "Collectable_HoL8BoxLittle"])
})

test("a card of many rewards shows the package's own picture, else the bundle chest", () => {
    expect(layersOf({ packageID: "1877", packageIDs: "1878,1879" })).toEqual(["Package1877"])
    expect(layersOf({ packageID: "1890", packageIDs: "1878,1879" })).toEqual(["EventPackageBundle_Default"])
    expect(layersOf({ packageID: "1891", packageIDs: "1879,1880" })).toEqual(["EventPackageBundle_Temporary"])
    expect(layersOf({ packageID: "1892", equipmentAmount: "3" })).toEqual(["EventPackageBundle_Default"])
})

test("a reward the game draws from parts, or whose picture the CDN lacks, has none", () => {
    expect(layersOf({ packageID: "1701", rewardBags: "54+1" })).toEqual([])
    expect(layersOf({ packageID: "1992", vipTime: "86400" })).toEqual([])
    expect(layersOf({ packageID: "7", unitID: "999" })).toEqual([])
})

test("a currency's picture is named by its asset name, else its name", () => {
    expect(currencyAsset({ Name: "DecoCatalyst70", assetName: "DecoCatalyst" })).toBe("Collectable_Currency_DecoCatalyst")
    expect(currencyAsset({ Name: "SceatToken" })).toBe("Collectable_Currency_SceatToken")
})
