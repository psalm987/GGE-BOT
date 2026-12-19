import { expect, test } from "vitest"
import { StoreCurrency, storeBalancesIn } from "../src/store.ts"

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
