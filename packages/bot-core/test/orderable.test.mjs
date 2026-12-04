import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { orderOf, priceOf, armourerTools } = require("../orderable.js")

const troop = (extra = {}) => ({ wodID: 1, type: "Troop", name: "Barracks", role: "melee", buildingLevel: "1", recruitmentTime: "30", ...extra })
const tool = (extra = {}) => ({ wodID: 2, type: "Tool", name: "Workshop", typ: "Attack", ...extra })

describe("where an item is ordered from, or why it can't be", () => {
    test.each([
        ["a coin troop", troop({ costC1: "180" }), { list: 0 }],
        ["a dragon troop paid with dragon glass arrows", troop({ costDragonGlassArrows: "3" }), { list: 0 }],
        ["a ladder paid with wood and stone", tool({ costWood: "28", costStone: "12" }), { list: 1 }],
        ["a defence tool", tool({ name: "Dworkshop", typ: "Defence", costWood: "40" }), { list: 1 }],
        ["a glory tower paid with saws and metal plates", tool({ costComponent3: "1", costComponent8: "1", fameBonus: "1" }), { list: 1 }],
        ["a coin banner", tool({ costC1: "125", fameBonus: "1" }), { list: 1 }],
        ["a ruby tool", tool({ costC2: "14" }), { blocked: "rubies" }],
        ["a troop that costs coins and rubies", troop({ costC1: "300", costC2: "5" }), { blocked: "rubies" }],
        ["a ruby event tool, which no building makes either", tool({ name: "Eventtool", costC2: "9" }), { blocked: "rubies" }],
        ["an elite tool with no price", tool({ name: "Elitetool" }), { blocked: "rewardOnly" }],
        ["an event troop with no price", troop({ name: "Eventunit" }), { blocked: "rewardOnly" }],
        ["an event troop for coins", troop({ name: "Eventunit", costC1: "500" }), { blocked: "otherBuilding" }],
        ["a piggy bank for wood", tool({ name: "Eventtool", costWood: "1080" }), { blocked: "otherBuilding" }],
        ["a troop put in a workshop", troop({ name: "Workshop", costC1: "5" }), { blocked: "otherBuilding" }],
        ["a barracks troop with no building level, as the Forsaken maiden", troop({ costC1: "620", buildingLevel: undefined }), { blocked: "otherBuilding" }],
        ["a barracks troop with no recruitment time", troop({ costC1: "620", recruitmentTime: undefined }), { blocked: "otherBuilding" }],
        ["a workshop tool with a price the bot doesn't count", tool({ costSceatToken: "4" }), { blocked: "unknownPrice" }],
        ["nothing", undefined, { blocked: "rewardOnly" }],
    ])("%s", (_name, unit, expected) => {
        expect(orderOf(unit)).toEqual(expected)
    })
})

describe("what an item costs", () => {
    test("castle resources come out of the castle, and coins, components and dragon goods out of the account", () => {
        expect(priceOf(tool({ costWood: "28", costC1: "5", costComponent3: "2" }))).toEqual([["castle", "wood", 28], ["account", "coins", 5], ["account", "saws", 2]])
        expect(priceOf(troop({ costTwinFlameAxes: "4" }))).toEqual([["account", "twinFlameAxes", 4]])
    })

    test("an item it may not order has no price, so nothing pays for it", () => {
        expect(priceOf(tool({ costC1: "100", costC2: "1" }))).toEqual([])
    })
})

describe("what the armourer sells", () => {
    test("the tools of its coin packages, and none it sells only for rubies or that other shops sell", () => {
        const packages = [
            { packageID: "28", comment2: "Armorer", unitID: "614", packagePriceC1: "220" },
            { packageID: "275", comment2: "Armorer", unitID: "660", packagePriceC2: "90" },
            { packageID: "900", comment2: "Mercenary camp", unitID: "611", packagePriceC1: "100" },
            { packageID: "573", comment2: "Armorer", packagePriceC1: "900" },
        ]
        expect([...armourerTools(packages)]).toEqual([614])
    })
})
