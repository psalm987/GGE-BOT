import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const { shopView, priceFieldOf, currencyOfField } = require("../shopView.js")
const { SHOPS } = require("../shopTable.js")
const capture = require("./fixtures/protocol/sei-shops-20261219.json")

const packages = new Map(capture.packages.map(row => [Number(row.packageID), row]))
const entryOf = id => capture.sei.find(entry => entry.EID == id)
const eventRowOf = id => capture.events.find(row => Number(row.eventID) == id)
const view = (shop, levels = { level: 70, legendLevel: 50 }) => shopView(SHOPS[shop], { entry: entryOf(SHOPS[shop].event), eventRow: eventRowOf(SHOPS[shop].event), packages, ...levels })

describe("a currency and its price field", () => {
    test.each([["packagePriceC1", "coins"], ["packagePriceC2", "rubies"], ["costSceatToken", "sceatToken"], ["costImperialDucat", "imperialDucat"], ["costDragonriderLTPEToken", "dragonriderLTPEToken"]])(
        "%s is the price in %s, and back", (field, currency) => {
            expect(currencyOfField(field)).toBe(currency)
            expect(priceFieldOf(currency)).toBe(field)
        })

    test("a field that is no price has no currency", () => {
        expect(currencyOfField("packagePriceWood")).toBeUndefined()
        expect(currencyOfField("addGoldToken")).toBeUndefined()
    })
})

describe("the Master Blacksmith of 2026-12-19, for a level 70 player of legend level 50", () => {
    const tabs = view("blacksmith")
    const counts = Object.fromEntries(tabs.map(tab => [tab.currency, tab.items.length]))

    test("has the game's tabs: Sceat, gold and silver first, then the rest as the packages first name them", () => {
        expect(tabs.map(tab => tab.currency)).toEqual(["sceatToken", "goldToken", "silverToken", "imperialDucat", "offeringShard", "xmasLTPEToken", "dragonriderLTPEToken", "rubies"])
    })

    test("lists on each tab the packages it shows that player: 263 of the 412, as the rest are for other levels", () => {
        expect(counts).toEqual({ sceatToken: 23, goldToken: 65, silverToken: 108, imperialDucat: 15, offeringShard: 1, xmasLTPEToken: 20, dragonriderLTPEToken: 20, rubies: 11 })
    })

    test("prices every item in its tab's currency and keeps the game's sort order", () => {
        for (const tab of tabs) {
            const sortOrders = tab.items.map(item => Number(packages.get(item.pid).sortOrder ?? 0))
            expect(sortOrders, tab.currency).toEqual([...sortOrders].sort((a, b) => a - b))
            for (const item of tab.items)
                expect(item.price, `${tab.currency} ${item.pid}`).toBe(Number(packages.get(item.pid)[priceFieldOf(tab.currency)]))
        }
    })

    test("sells the gold-to-silver package a live purchase bought on the gold tab", () => {
        expect(tabs.find(tab => tab.currency == "goldToken").items).toContainEqual({ pid: 3021, amount: 2, price: 1, maxPerClick: 1000 })
    })
})

test("the Armourer of 2026-12-19 has a coin tab and a ruby tab, and skips the package the game's data lacks", () => {
    const tabs = view("armourer")
    expect(tabs.map(tab => tab.currency)).toEqual(["coins", "rubies"])
    expect(tabs.flatMap(tab => tab.items).some(item => item.pid == 479)).toBe(false)
})

describe("which packages a shop shows", () => {
    const shop = { event: 1 }
    const rows = [
        { packageID: "1", sortOrder: "3", costGoldToken: "5" },
        { packageID: "2", sortOrder: "1", costSilverToken: "7", stock: "4", maxBuyPerClick: "2", unitID: "9", unitAmount: "10" },
        { packageID: "3", sortOrder: "2", costGoldToken: "6", hideInShop: "1" },
        { packageID: "4", sortOrder: "2", costGoldToken: "6", excludedAreaTypes: "3,1" },
        { packageID: "5", sortOrder: "2", costGoldToken: "6", excludedAreaTypes: "3,22" },
        { packageID: "6", costGoldToken: "6", minLevel: 71 },
        { packageID: "7", costGoldToken: "6", minLevel: 20, maxLevel: "69" },
        { packageID: "8", costGoldToken: "6", minLegendLevel: "200", maxLegendLevel: "649" },
        { packageID: "9", sortOrder: "0", costGoldToken: "6", maxLegendLevel: "50" },
        { packageID: "10", sortOrder: "4", costSilverToken: "2", costGoldToken: "1" },
    ]
    const of = (entry, more = {}) => shopView(shop, { entry, packages: new Map(rows.map(row => [Number(row.packageID), row])), level: 70, legendLevel: 50, ...more })
    const pids = tabs => tabs.map(tab => [tab.currency, tab.items.map(item => item.pid)])

    test("none while the event is not open", () => expect(of(undefined)).toEqual([]))

    test("hides what the game hides from a castle: hidden packages, the castle area excluded, and levels out of bounds", () => {
        expect(pids(of({ PIDS: "1,2,3,4,5,6,7,8,9" }))).toEqual([["goldToken", [9, 5, 1]], ["silverToken", [2]]])
    })

    test("makes a tab of each package's first price only, and puts a package on every tab it can be paid on, in that tab's currency", () => {
        expect(of({ PIDS: "10" }).map(tab => tab.currency)).toEqual(["silverToken"])
        expect(of({ PIDS: "1,10" }).map(tab => [tab.currency, tab.items.map(item => [item.pid, item.price])])).toEqual([["goldToken", [[1, 5], [10, 1]]], ["silverToken", [[10, 2]]]])
    })

    test("lists the event row's packages and the entry's, once each", () => {
        const withRow = shopView(shop, { entry: { PIDS: "2,1" }, eventRow: { packageIDs: "1+5+" }, packages: new Map(rows.map(row => [Number(row.packageID), row])), level: 70, legendLevel: 50 })
        expect(pids(withRow)).toEqual([["silverToken", [2]], ["goldToken", [5, 1]]])
    })

    test("an item carries its pack size, its stock, its per-click limit and the troop or tool it holds", () => {
        expect(of({ PIDS: [2] })[0].items).toEqual([{ pid: 2, amount: 10, price: 7, maxPerClick: 2, stock: 4, unit: 9 }])
    })

    test("an item without its own per-click limit has the game's, 1,000", () => {
        expect(of({ PIDS: [1] })[0].items).toEqual([{ pid: 1, amount: 1, price: 5, maxPerClick: 1000 }])
    })

    test("a level the bot hasn't read yet hides nothing by level", () => {
        expect(pids(of({ PIDS: "6,7,8" }, { level: NaN, legendLevel: NaN }))).toEqual([["goldToken", [6, 7, 8]]])
    })
})
