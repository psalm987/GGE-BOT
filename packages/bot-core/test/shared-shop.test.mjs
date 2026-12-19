import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"
import { StoreShop } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { sharedShop, capsOf } = require("../storeShop.js")
const { shopView } = require("../shopView.js")
const { SHOPS } = require("../shopTable.js")
const capture = require("./fixtures/protocol/sei-shops-20261219.json")

const NOW = Date.parse("2026-12-19T12:00:00Z")
const SEEN = NOW - 2 * 3600_000
const ENDS = NOW + 3 * 86_400_000
const packages = new Map(capture.packages.map(row => [Number(row.packageID), row]))
const eventRows = new Map(capture.events.map(row => [Number(row.eventID), row]))
const listedOf = (id, at = { seenAt: SEEN, endsAt: ENDS }) => ({ entry: { PIDS: String(capture.sei.find(entry => entry.EID == SHOPS[id].event).PIDS).split(",").map(Number) }, ...at })
const data = { packages, eventRows, caps: new Map([["imperialDucat", 2_000]]) }
const read = (id, account = {}, listed = listedOf(id)) => sharedShop(id, { listed, now: NOW, ...data, balances: {}, ...account })
const unlisted = id => sharedShop(id, { listed: undefined, now: NOW, ...data, balances: {} })

describe("a shop read from the lists a bot on the server saw, for an account whose bot is stopped", () => {
    const account = { level: 70, legendLevel: 50, balances: { goldToken: 100_000, imperialDucat: 12, rubies: 1_284 } }
    const shop = read("blacksmith", account)

    test("shows the tabs and packages the account's own bot would, by its levels, and says when the lists were seen", () => {
        const own = shopView(SHOPS.blacksmith, { entry: listedOf("blacksmith").entry, eventRow: eventRows.get(116), packages, level: 70, legendLevel: 50 })
        expect(StoreShop.parse(shop)).toEqual(shop)
        expect(shop.tabs.map(tab => [tab.id, tab.items])).toEqual(own.map(tab => [tab.currency, tab.items]))
        expect(shop).toMatchObject({ id: "blacksmith", services: [], endsAt: ENDS, shared: { seenAt: SEEN } })
        expect(shop.reason).toBeUndefined()
    })

    test("can't be bought from on any tab, even the one the Store buys from, and keeps why the others never can", () => {
        expect(shop.tabs.every(tab => tab.canBuy === false)).toBe(true)
        expect(shop.tabs.find(tab => tab.id === "goldToken").reason).toBeUndefined()
        expect(shop.tabs.find(tab => tab.id === "silverToken").reason).toBe("unconfirmed")
    })

    test("carries the account's own balances and the game's caps", () => {
        expect(shop.tabs.find(tab => tab.id === "goldToken")).toMatchObject({ balance: 100_000 })
        expect(shop.tabs.find(tab => tab.id === "imperialDucat")).toMatchObject({ balance: 12, cap: 2_000 })
        expect(shop.tabs.find(tab => tab.id === "sceatToken").balance, "a currency the last report lacks").toBeUndefined()
    })

    test("with no levels known it hides no package by level", () => {
        const count = shop => shop.tabs.reduce((sum, tab) => sum + tab.items.length, 0)
        expect(count(read("blacksmith"))).toBeGreaterThan(count(shop))
    })
})

describe("a shop with no live list on the server", () => {
    test("reads as closed when no bot on the server listed its event", () => {
        expect(unlisted("armourer")).toEqual({ id: "armourer", tabs: [], services: [], reason: "closed" })
    })

    test("reads as closed when the event the list came with has ended, and still says when it was seen", () => {
        expect(read("armourer", {}, listedOf("armourer", { seenAt: SEEN, endsAt: NOW }))).toEqual({ id: "armourer", tabs: [], services: [], reason: "closed", shared: { seenAt: SEEN } })
    })

    test("is none for the King's Market, which no event lists", () => {
        expect(unlisted("kingsMarket")).toBeUndefined()
    })
})

test("a currency's cap is its soft cap from the game, unless the game hides it", () => {
    const currencies = [{ currencyID: 1, Name: "ImperialDucat" }, { currencyID: 2, Name: "SceatToken" }, { currencyID: 3, Name: "GoldToken" }]
    const caps = [{ currencyID: 1, softCap: 2000 }, { currencyID: 2, softCap: 99999, hideClientCapDisplay: 1 }, { currencyID: 3, softCap: 0 }]
    expect(capsOf(currencies, caps)).toEqual(new Map([["imperialDucat", 2000]]))
})
