import { describe, expect, test, vi } from "vitest"
import type { StoreItem, StoreNames, StoreShop, StoreTab } from "@gge/contracts"
import { agoText } from "../src/store/format.ts"
import {
    activeTab, automationHref, balanceOf, cardState, clampQuantity, currencyName, matchesSearch, maxQuantity, packageName, phaseOf, readsWithoutBot, sharedSince, unbuyable,
} from "../src/store/store-model.ts"

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { origin: "http://localhost" } } }) })

const item = (patch: Partial<StoreItem> = {}): StoreItem => ({ pid: 1, amount: 1, price: 100, maxPerClick: null, ...patch })
const tab = (patch: Partial<StoreTab> = {}): StoreTab => ({ id: "goldToken", items: [], canBuy: true, ...patch })

describe("what one press may buy", () => {
    test("is what the balance pays for", () => expect(maxQuantity(item({ price: 300 }), 1_000)).toBe(3))
    test("is capped by the game's per-click limit and by the stock left", () => {
        expect(maxQuantity(item({ maxPerClick: 5 }), 1_000_000)).toBe(5)
        expect(maxQuantity(item({ stock: 9, left: 2 }), 1_000_000)).toBe(2)
        expect(maxQuantity(item({ stock: 9 }), 1_000_000)).toBe(9)
    })
    test("is never more than the game's own ceiling, and is zero when the balance can't pay", () => {
        expect(maxQuantity(item({ price: 1 }), 10_000_000)).toBe(100_000)
        expect(maxQuantity(item(), 99)).toBe(0)
    })
    test("is one while the balance is not known, so the server decides", () => expect(maxQuantity(item(), undefined)).toBe(1))
    test("a typed quantity is a whole number from 1 up to the most", () => {
        expect(clampQuantity(0, 5)).toBe(1)
        expect(clampQuantity(9.7, 5)).toBe(5)
        expect(clampQuantity(Number.NaN, 5)).toBe(1)
        expect(clampQuantity(3, 0)).toBe(1)
    })
})

describe("a card's state", () => {
    test("sold out comes first, then the tab's reason, then the balance", () => {
        expect(cardState(item({ stock: 2, left: 0 }), 1_000, "closed")).toEqual({ kind: "soldOut" })
        expect(cardState(item(), 1_000, "closed")).toEqual({ kind: "blocked", reason: "closed" })
        expect(cardState(item(), 40, undefined)).toEqual({ kind: "tooExpensive", short: 60 })
        expect(cardState(item(), 100, undefined)).toEqual({ kind: "ready" })
        expect(cardState(item(), undefined, undefined)).toEqual({ kind: "ready" })
    })
    test("a stopped bot, or a tab the app may not buy from, blocks", () => {
        expect(unbuyable(tab(), false)).toBe("stopped")
        expect(unbuyable(tab({ canBuy: false }), true)).toBe("unconfirmed")
        expect(unbuyable(tab({ canBuy: false, reason: "priceUnknown" }), true)).toBe("priceUnknown")
        expect(unbuyable(tab(), true)).toBeUndefined()
        expect(unbuyable(undefined, true)).toBeUndefined()
    })
})

describe("the balance and the names", () => {
    test("the live status beats the read's own figure", () => {
        expect(balanceOf("goldToken", { goldToken: 50 }, tab({ balance: 10 }))).toBe(50)
        expect(balanceOf("goldToken", {}, tab({ balance: 10 }))).toBe(10)
        expect(balanceOf(undefined, { coins: 5 }, undefined)).toBeUndefined()
    })
    test("names come from the published list", () => {
        const names: StoreNames = { currencies: [{ currency: "goldToken", name: "Gold pieces" }], packages: [{ pid: 3021, name: "Gold to Silver" }] }
        expect(currencyName(names, "goldToken")).toBe("Gold pieces")
        expect(currencyName(names, "coins")).toBeUndefined()
        expect(packageName(names, 3021)).toBe("Gold to Silver")
        expect(packageName(undefined, 3021)).toBeUndefined()
    })
    test("a search needs every word", () => {
        expect(matchesSearch("Gold to Silver #3021", "silver gold")).toBe(true)
        expect(matchesSearch("Gold to Silver #3021", "3021")).toBe(true)
        expect(matchesSearch("Gold to Silver", "bell")).toBe(false)
        expect(matchesSearch("Gold to Silver", "  ")).toBe(true)
    })
})

describe("a purchase's outcome", () => {
    test("a bought answer carries the new balance when the bot has it", () => {
        expect(phaseOf({ status: "done", result: { ok: true, balanceAfter: 90 } })).toEqual({ step: "done", balanceAfter: 90 })
        expect(phaseOf({ status: "done", result: { ok: true } })).toEqual({ step: "done" })
    })
    test("a refusal keeps its reason and the game's code", () => {
        expect(phaseOf({ status: "done", result: { ok: false, reason: "refused", code: "X" } })).toEqual({ step: "refused", reason: "refused", code: "X" })
        expect(phaseOf({ status: "done", result: { ok: false, reason: "priceMoved" } })).toEqual({ step: "refused", reason: "priceMoved" })
    })
    test("no answer, and a game that didn't answer, are both unknown, so neither reads as a failure to retry", () => {
        expect(phaseOf({ status: "unknown" })).toEqual({ step: "unknown" })
        expect(phaseOf({ status: "done", result: { ok: false, reason: "noReply" } })).toEqual({ step: "unknown" })
    })
})

describe("the shops", () => {
    test("the open tab is the one the address names, or the shop's first when the address names none it has", () => {
        const read = { id: "blacksmith" as const, tabs: [tab({ id: "sceatToken" }), tab({ id: "xmasLTPEToken" })], services: [] }
        expect(activeTab(read, "xmasLTPEToken")?.id).toBe("xmasLTPEToken")
        expect(activeTab(read, "gold")?.id).toBe("sceatToken")
        expect(activeTab(read, null)?.id).toBe("sceatToken")
        expect(activeTab({ ...read, tabs: [] }, "sceatToken")).toBeUndefined()
        expect(activeTab(undefined, "sceatToken")).toBeUndefined()
    })
    test("each shop links to the tab that holds its settings", () => {
        expect(automationHref("a1", "blacksmith")).toBe("/a/a1/shops?tab=eventShopBlacksmith")
        expect(automationHref("a1", "armourer")).toBe("/a/a1/shops?tab=buyTools")
        expect(automationHref("a1", "nomadKhan")).toBe("/a/a1/shops?tab=eventShopNomadKhan")
        expect(automationHref("a1", "samurai")).toBe("/a/a1/shops?tab=eventShopSamurai")
        expect(automationHref("a1", "kingsMarket")).toBe("/a/a1/account/overseers")
    })
})

describe("a stopped bot's Store", () => {
    const shop = (patch: Partial<StoreShop> = {}): StoreShop => ({ id: "blacksmith", tabs: [tab({ canBuy: false })], services: [], ...patch })

    test("reads every event shop from the server's shared lists, but not the King's Market, which no event lists", () => {
        expect((["blacksmith", "armourer", "nomadKhan", "samurai"] as const).every(readsWithoutBot)).toBe(true)
        expect(readsWithoutBot("kingsMarket")).toBe(false)
    })

    test("says when the shared lists were seen while it shows them, and not for its own bot's read or a closed shop", () => {
        expect(sharedSince(shop({ shared: { seenAt: 1_000 } }))).toBe(1_000)
        expect(sharedSince(shop())).toBeUndefined()
        expect(sharedSince(shop({ tabs: [], reason: "closed", shared: { seenAt: 1_000 } }))).toBeUndefined()
        expect(sharedSince(undefined)).toBeUndefined()
    })
})

describe("how long ago something was", () => {
    test("is in the largest whole unit, in the player's language", () => {
        expect(agoText(30_000, "en")).toBe("1 minute ago")
        expect(agoText(2 * 3600_000 + 20 * 60_000, "en")).toBe("2 hours ago")
        expect(agoText(3 * 86_400_000, "en")).toBe("3 days ago")
        expect(agoText(5 * 60_000, "de")).toBe("vor 5 Minuten")
    })
})
