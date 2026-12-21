import { describe, expect, test } from "vitest"
import { MAIN_CASTLE, type PluginCatalogEntry } from "@gge/contracts"
import { optionValues } from "../src/plugin-values.ts"
import { badgesOf, hasRule, logsOnly, newKeep, ruleOf, settingsWithRule, storePluginOf, withRule } from "../src/store/store-refill.ts"

const eventShop: PluginCatalogEntry = {
    key: "eventShopSamurai", force: false, hidden: false, options: [
        { type: "Rows", key: "shopPackages", default: [], columns: [{ key: "shopPackage", type: "number", min: 1, max: 99_999_999 }, { key: "shopMost", type: "number", min: 1, max: 1000, default: 1 }] },
        {
            type: "Rows", key: "shopRefills", default: [],
            columns: [{ key: "shopPackage", type: "number", min: 1, max: 99_999_999 }, { key: "shopBelow", type: "number", min: 1, max: 2_000_000_000, default: 100 }, { key: "shopPacks", type: "number", min: 1, max: 99, default: 1 }],
        },
        { type: "Checkbox", key: "shopLogOnly", default: true },
    ],
}
const armourer: PluginCatalogEntry = {
    key: "buyTools", force: false, hidden: false, options: [
        { type: "Rows", key: "targets", default: [], columns: [{ key: "castle", type: "castle", legacyKingdom: "kingdom" }, { key: "tool", type: "tool", source: "buy" }, { key: "stock", type: "number", min: 0, max: 2_000_000_000, default: 0 }] },
        { type: "Number", key: "margin", min: 0, max: 1_000_000, default: 4000 },
        { type: "Checkbox", key: "dryRunOrders", default: false },
    ],
}
const main = (kingdom = 0) => ({ kingdom, id: MAIN_CASTLE })

describe("each Store shop's buying plugin", () => {
    test("is the plugin the Shops module held for it, and the King's Market has none", () => {
        expect(storePluginOf("blacksmith")).toBe("eventShopBlacksmith")
        expect(storePluginOf("armourer")).toBe("buyTools")
        expect(storePluginOf("nomadKhan")).toBe("eventShopNomadKhan")
        expect(storePluginOf("samurai")).toBe("eventShopSamurai")
        expect(storePluginOf("kingsMarket")).toBeUndefined()
    })
})

describe("an event shop package's rule", () => {
    const saved = { shopPackages: [{ shopPackage: 1, shopMost: 3 }, { shopPackage: 2, shopMost: 1 }], shopRefills: [{ shopPackage: 2, shopBelow: 500, shopPacks: 4 }] }

    test("reads its row of the list and its refill row from the settings players saved on the Shops page", () => {
        const options = optionValues(eventShop, saved)
        expect(ruleOf("samurai", options, 1, undefined)).toEqual({ kind: "eventShop", most: 3 })
        expect(ruleOf("samurai", options, 2, 215)).toEqual({ kind: "eventShop", most: 1, refill: { below: 500, packs: 4 } })
        expect(ruleOf("samurai", options, 9, undefined)).toEqual({ kind: "eventShop" })
    })

    test("writes back in place, so the list keeps its order, and a new package goes last", () => {
        const options = optionValues(eventShop, saved)
        expect(withRule(options, 1, { kind: "eventShop", most: 5 }).shopPackages).toEqual([{ shopPackage: 1, shopMost: 5 }, { shopPackage: 2, shopMost: 1 }])
        expect(withRule(options, 9, { kind: "eventShop", refill: { below: 10, packs: 1 } })).toMatchObject({
            shopPackages: saved.shopPackages, shopRefills: [...saved.shopRefills, { shopPackage: 9, shopBelow: 10, shopPacks: 1 }],
        })
    })

    test("cleared, its rows go and every other package's stay", () => {
        const options = optionValues(eventShop, saved)
        expect(withRule(options, 2, { kind: "eventShop" })).toMatchObject({ shopPackages: [{ shopPackage: 1, shopMost: 3 }], shopRefills: [] })
    })
})

describe("an armourer package's rule", () => {
    test("is the stock of the tool inside it kept in each castle, a kingdom row from before castles reading as its main castle", () => {
        const options = optionValues(armourer, { targets: [{ kingdom: 0, tool: 614, stock: 900 }, { castle: { kingdom: 1, id: 33 }, tool: 614, stock: 50 }, { castle: main(), tool: 611, stock: 1 }] })
        expect(ruleOf("armourer", options, 28, 614)).toEqual({ kind: "armourer", tool: 614, keeps: [{ castle: main(), stock: 900 }, { castle: { kingdom: 1, id: 33 }, stock: 50 }] })
        expect(ruleOf("armourer", options, 99, undefined)).toBeUndefined()
    })

    test("writes its rows where the tool's first row was and keeps the other tools' rows", () => {
        const options = optionValues(armourer, { targets: [{ castle: main(), tool: 611, stock: 1 }, { castle: main(), tool: 614, stock: 900 }, { castle: main(), tool: 637, stock: 2 }] })
        expect(withRule(options, 28, { kind: "armourer", tool: 614, keeps: [{ castle: main(), stock: 1200 }, { castle: main(1), stock: 10 }] }).targets).toEqual([
            { castle: main(), tool: 611, stock: 1 }, { castle: main(), tool: 614, stock: 1200 }, { castle: main(1), tool: 614, stock: 10 }, { castle: main(), tool: 637, stock: 2 },
        ])
    })

    test("a new row picks the main castle first, then a castle no row names yet", () => {
        const castles = [{ kingdom: 0, id: 10 }, { kingdom: 2, id: 40 }]
        expect(newKeep([], castles)).toEqual({ castle: main(), stock: 1000 })
        expect(newKeep([{ castle: main(), stock: 5 }, { castle: { kingdom: 0, id: 10 }, stock: 5 }], castles)).toEqual({ castle: { kingdom: 2, id: 40 }, stock: 1000 })
    })
})

describe("saving one item's rule", () => {
    test("keeps every other plugin and option as saved, and turns the shop's plugin on when a rule is set", () => {
        const saved = { feast: { enabled: true, options: { x: 1 } }, eventShopSamurai: { enabled: false, options: { shopLogOnly: false } } }
        expect(settingsWithRule(saved, eventShop, 7, { kind: "eventShop", refill: { below: 100, packs: 2 } })).toEqual({
            feast: { enabled: true, options: { x: 1 } },
            eventShopSamurai: { enabled: true, options: { shopLogOnly: false, shopRefills: [{ shopPackage: 7, shopBelow: 100, shopPacks: 2 }] } },
        })
    })

    test("clearing a rule leaves the switch as it was", () => {
        const saved = { buyTools: { enabled: false, options: { targets: [{ castle: main(), tool: 614, stock: 5 }] } } }
        expect(settingsWithRule(saved, armourer, 28, { kind: "armourer", tool: 614, keeps: [] }).buyTools).toEqual({ enabled: false, options: {} })
        expect(hasRule({ kind: "armourer", tool: 614, keeps: [] })).toBe(false)
    })
})

describe("Log only, which stops refills", () => {
    test("is on for an event shop whose option was never saved, and off once saved off", () => {
        expect(logsOnly("samurai", optionValues(eventShop, {}))).toBe(true)
        expect(logsOnly("samurai", optionValues(eventShop, { shopLogOnly: false }))).toBe(false)
    })

    test("is the armourer's dry run, off unless saved on, and the King's Market has none", () => {
        expect(logsOnly("armourer", optionValues(armourer, {}))).toBe(false)
        expect(logsOnly("armourer", optionValues(armourer, { dryRunOrders: true }))).toBe(true)
        expect(logsOnly("kingsMarket", {})).toBe(false)
    })

    test("turned off with the rule's save, in the same settings", () => {
        const saved = { eventShopSamurai: { enabled: true, options: {} } }
        expect(settingsWithRule(saved, eventShop, 7, { kind: "eventShop", most: 2 }, { shopLogOnly: false }).eventShopSamurai).toEqual({
            enabled: true, options: { shopPackages: [{ shopPackage: 7, shopMost: 2 }], shopLogOnly: false },
        })
    })
})

describe("an item card's badge", () => {
    test("names the refill and the pass's count of an event shop package, and the stock an armourer package keeps", () => {
        expect(badgesOf({ kind: "eventShop", most: 2, refill: { below: 500, packs: 1 } })).toEqual([
            { key: "store.auto.badge.refill", values: { below: 500 } }, { key: "store.auto.badge.each", values: { most: 2 } },
        ])
        expect(badgesOf({ kind: "armourer", tool: 614, keeps: [{ castle: main(), stock: 900 }] })).toEqual([{ key: "store.auto.badge.keep", values: { stock: 900 } }])
        expect(badgesOf({ kind: "armourer", tool: 614, keeps: [{ castle: main(), stock: 9 }, { castle: main(1), stock: 9 }] })).toEqual([{ key: "store.auto.badge.keepCastles", values: { castles: 2 } }])
        expect(badgesOf({ kind: "eventShop" })).toEqual([])
        expect(badgesOf(undefined)).toEqual([])
    })
})
