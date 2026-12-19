import { expect, test } from "vitest"
import { StoreCurrency, StoreShop, storeBalancesIn } from "../src/store.ts"
import { ShopListed } from "../src/worker-messages.ts"

test("a currency is any key the worker's resources can hold, so a tab an event brings needs no change here", () => {
    for (const key of ["coins", "rubies", "sceatToken", "xmasLTPEToken", "dragonriderLTPEToken", "1MinSkip"])
        expect(StoreCurrency.safeParse(key).success, key).toBe(true)
    for (const key of ["", "Coins", "gold token", "__proto__", "x".repeat(65)])
        expect(StoreCurrency.safeParse(key).success, key).toBe(false)
})

test("the balances are every number the worker's resources hold, and leave out what the game hasn't said", () => {
    const report = { cash: 5, resources: { coins: 50_000, rubies: 203_255, xmasLTPEToken: 40, silverToken: 0, riftCoin: null, sceatToken: Number.NaN, note: "x" } }
    expect(storeBalancesIn(report)).toEqual({ coins: 50_000, rubies: 203_255, xmasLTPEToken: 40, silverToken: 0 })
    expect(storeBalancesIn({ resources: { "Bad key": 1 } })).toEqual({})
    expect(storeBalancesIn(null)).toEqual({})
})

test("a shop read from the lists another bot on the server saw says when it saw them", () => {
    const shop = { id: "blacksmith", tabs: [], services: [], endsAt: 1_800_000_000_000, shared: { seenAt: 1_799_990_000_000 } }
    expect(StoreShop.parse(shop)).toEqual(shop)
    expect(StoreShop.safeParse({ ...shop, shared: {} }).success).toBe(false)
})

test("a worker's ShopListed message carries a shop event's package list, when the event ends, and nothing of the player", () => {
    const listed = { eventId: 116, endsAt: 1_800_000_000_000, entry: { PIDS: [3021, 3572] } }
    expect(ShopListed.parse({ ...listed, entry: { ...listed.entry, OP: [1] } })).toEqual(listed)
    expect(ShopListed.safeParse({ ...listed, entry: { PIDS: "3021,3572" } }).success).toBe(false)
    expect(ShopListed.safeParse({ ...listed, eventId: 0 }).success).toBe(false)
    expect(ShopListed.safeParse({ eventId: 116, endsAt: 1 }).success).toBe(false)
})
