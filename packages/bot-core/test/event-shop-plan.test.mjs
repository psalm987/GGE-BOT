import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const plan = require("../eventShopPlan.js")
const { loadModule } = require("./harness/load.cjs")

const HOUR = 3_600_000, DAY = 24 * HOUR, MINUTE = 60_000
const at = (iso) => Date.parse(iso)
const MONDAY_10 = at("2026-11-30T10:00:00Z")

describe("the weekly slot", () => {
    test("is the latest Monday 10:00 that has already passed, in the player's time", () => {
        expect(plan.lastSlot(at("2026-12-02T09:00:00Z"), 0, 10, 0)).toBe(MONDAY_10)
        expect(plan.lastSlot(MONDAY_10, 0, 10, 0)).toBe(MONDAY_10)
        expect(plan.lastSlot(MONDAY_10 - 1, 0, 10, 0)).toBe(MONDAY_10 - 7 * DAY)
        expect(plan.lastSlot(at("2026-12-02T09:00:00Z"), 0, 10, 2)).toBe(MONDAY_10 - 2 * HOUR)
    })
})

describe("the time zone", () => {
    test("takes half hours, as in +5:30 and -3:30, and rounds anything finer to the nearest half hour", () => {
        expect(plan.optionDefs().find(o => o.key == "shopUtcOffset")).toMatchObject({ step: 0.5, min: -12, max: 14 })
        expect(plan.readSettings({ shopUtcOffset: 5.5 }).utcOffset).toBe(5.5)
        expect(plan.readSettings({ shopUtcOffset: -3.4 }).utcOffset).toBe(-3.5)
        expect(plan.readSettings({ shopUtcOffset: 5.3 }).utcOffset).toBe(5.5)
        expect(plan.lastSlot(at("2026-11-30T04:30:00Z"), 0, 10, 5.5)).toBe(MONDAY_10 - 5.5 * HOUR)
    })
})

describe("when a pass is due", () => {
    const ledger = (more = {}) => ({ endsAt: at("2026-12-10T00:00:00Z"), spent: 0, startDone: false, endDone: false, lastPassAt: 0, weeklySlot: 0, ...more })
    const base = { rule: "atStart", minutesBefore: 30, currencyAt: 0, day: 0, hour: 10, utcOffset: 0 }
    const now = at("2026-12-02T12:00:00Z")

    test("once when the event starts, not again for the same event", () => {
        expect(plan.due({ ...base, rule: "atStart" }, ledger(), now)).toBe(true)
        expect(plan.due({ ...base, rule: "atStart" }, ledger({ startDone: true }), now)).toBe(false)
    })

    test("some minutes before the event ends, once", () => {
        const endsAt = now + 20 * MINUTE
        expect(plan.due({ ...base, rule: "beforeEnd" }, ledger({ endsAt }), now)).toBe(true)
        expect(plan.due({ ...base, rule: "beforeEnd" }, ledger({ endsAt: now + 31 * MINUTE }), now)).toBe(false)
        expect(plan.due({ ...base, rule: "beforeEnd" }, ledger({ endsAt, endDone: true }), now)).toBe(false)
    })

    test("when the currency reaches the amount, with half an hour between passes", () => {
        const rule = { ...base, rule: "currencyReaches", currencyAt: 5000 }
        expect(plan.due(rule, ledger(), now, { balance: 5000 })).toBe(true)
        expect(plan.due(rule, ledger(), now, { balance: 4999 })).toBe(false)
        expect(plan.due(rule, ledger(), now, {})).toBe(false)
        expect(plan.due(rule, ledger({ lastPassAt: now - 10 * MINUTE }), now, { balance: 9000 })).toBe(false)
        expect(plan.due(rule, ledger({ lastPassAt: now - 31 * MINUTE }), now, { balance: 9000 })).toBe(true)
    })

    test("by hand, only for the first look after the bot starts", () => {
        expect(plan.due({ ...base, rule: "byHand" }, ledger(), now, { handRan: false })).toBe(true)
        expect(plan.due({ ...base, rule: "byHand" }, ledger(), now, { handRan: true })).toBe(false)
    })

    test("weekly on Monday 10:00: due after the slot, once, and not for a slot missed by more than a day", () => {
        const weekly = { ...base, rule: "weekly" }
        expect(plan.due(weekly, ledger(), MONDAY_10 - 1)).toBe(false)
        expect(plan.due(weekly, ledger({ weeklySlot: MONDAY_10 - 7 * DAY }), MONDAY_10 + 5 * MINUTE)).toBe(true)
        expect(plan.due(weekly, ledger({ weeklySlot: MONDAY_10 }), MONDAY_10 + 5 * MINUTE)).toBe(false)
        expect(plan.due(weekly, ledger({ weeklySlot: MONDAY_10 }), MONDAY_10 + 6 * DAY)).toBe(false)
        expect(plan.due(weekly, ledger({ weeklySlot: MONDAY_10 }), MONDAY_10 + 7 * DAY + MINUTE)).toBe(true)
        expect(plan.due(weekly, ledger({ weeklySlot: MONDAY_10 - 7 * DAY }), MONDAY_10 + 25 * HOUR)).toBe(false)
    })
})

describe("the ledger of one event", () => {
    test("is kept for the same event and reset for a new one, keeping the weekly slot", () => {
        const kept = { endsAt: 1_000_000, spent: 400, startDone: true, endDone: true, lastPassAt: 5, weeklySlot: 9 }
        expect(plan.ledgerFor(kept, 1_000_000 + 5 * MINUTE)).toMatchObject({ spent: 400, startDone: true })
        expect(plan.ledgerFor(kept, 1_000_000 + 7 * DAY)).toEqual({ endsAt: 1_000_000 + 7 * DAY, spent: 0, startDone: false, endDone: false, lastPassAt: 5, weeklySlot: 9 })
        expect(plan.ledgerFor(undefined, 77)).toMatchObject({ endsAt: 77, spent: 0, weeklySlot: 0 })
    })

    test("marks a pass done for its rule and counts the spend", () => {
        const l = { endsAt: 1, spent: 100, startDone: false, endDone: false, lastPassAt: 0, weeklySlot: 0 }
        expect(plan.markPass(l, { rule: "atStart", now: 50, spent: 25 })).toMatchObject({ startDone: true, spent: 125, lastPassAt: 50 })
        expect(plan.markPass(l, { rule: "beforeEnd", now: 50, spent: 0 })).toMatchObject({ endDone: true })
        expect(plan.markPass(l, { rule: "weekly", now: 50, spent: 0, slot: MONDAY_10 })).toMatchObject({ weeklySlot: MONDAY_10 })
    })
})

describe("one pass over the list", () => {
    const pack = (price, more = {}) => ({ price, listed: true, perClick: Infinity, soldOut: false, ...more })
    const list = [{ pid: 1, most: 3 }, { pid: 2, most: 2 }, { pid: 3, most: 5 }]
    const reading = (balance, packages) => ({ balance, packages: new Map(Object.entries(packages).map(([k, v]) => [Number(k), v])) })

    test("buys the list in order, up to the most of each", () => {
        const { orders, skipped } = plan.planPass(list, reading(10_000, { 1: pack(100), 2: pack(200), 3: pack(50) }), { floor: 0, cap: 0, spent: 0 })
        expect(orders).toEqual([{ pid: 1, amount: 3, cost: 300 }, { pid: 2, amount: 2, cost: 400 }, { pid: 3, amount: 5, cost: 250 }])
        expect(skipped).toEqual([])
    })

    test("stops at the currency floor, buying what still fits", () => {
        const { orders, skipped } = plan.planPass(list, reading(1000, { 1: pack(100), 2: pack(200), 3: pack(50) }), { floor: 600, cap: 0, spent: 0 })
        expect(orders).toEqual([{ pid: 1, amount: 3, cost: 300 }, { pid: 3, amount: 2, cost: 100 }])
        expect(skipped).toEqual([{ pid: 2, reason: "floor" }])
    })

    test("stops at the spend cap for the event, counting what an earlier pass spent", () => {
        const { orders, skipped } = plan.planPass(list, reading(10_000, { 1: pack(100), 2: pack(200), 3: pack(50) }), { floor: 0, cap: 500, spent: 150 })
        expect(orders).toEqual([{ pid: 1, amount: 3, cost: 300 }, { pid: 3, amount: 1, cost: 50 }])
        expect(skipped).toEqual([{ pid: 2, reason: "cap" }])
    })

    test("skips a sold-out package and buys the next one", () => {
        const { orders, skipped } = plan.planPass(list, reading(10_000, { 1: pack(100, { soldOut: true }), 2: pack(200), 3: pack(50) }), { floor: 0, cap: 0, spent: 0 })
        expect(orders.map(o => o.pid)).toEqual([2, 3])
        expect(skipped).toEqual([{ pid: 1, reason: "soldOut" }])
    })

    test("skips a package the shop doesn't list, one with no known price and one the game doesn't know", () => {
        const { orders, skipped } = plan.planPass(list, reading(10_000, { 1: pack(100, { listed: false }), 2: pack(undefined) }), { floor: 0, cap: 0, spent: 0 })
        expect(orders).toEqual([])
        expect(skipped).toEqual([{ pid: 1, reason: "notListed" }, { pid: 2, reason: "unpriced" }, { pid: 3, reason: "unknown" }])
    })

    test("takes no more than one click allows, and nothing when the balance is unknown", () => {
        expect(plan.planPass([{ pid: 1, most: 9 }], reading(10_000, { 1: pack(100, { perClick: 4 }) }), { floor: 0, cap: 0, spent: 0 }).orders).toEqual([{ pid: 1, amount: 4, cost: 400 }])
        expect(plan.planPass(list, reading(undefined, { 1: pack(100) }), { floor: 0, cap: 0, spent: 0 }).orders).toEqual([])
    })
})

describe("the settings", () => {
    test("read a list of rows into packages and counts, dropping rows without a package", () => {
        expect(plan.readList([{ shopPackage: 3307, shopMost: 4 }, { shopMost: 2 }, { shopPackage: 5 }, { shopPackage: 6, shopMost: 0 }]))
            .toEqual([{ pid: 3307, most: 4 }, { pid: 5, most: 1 }, { pid: 6, most: 1 }])
        expect(plan.readList(undefined)).toEqual([])
    })

    test("treat Log only as on unless it is switched off on purpose", () => {
        expect(plan.logOnly({})).toBe(true)
        expect(plan.logOnly({ shopLogOnly: true })).toBe(true)
        expect(plan.logOnly({ shopLogOnly: "false" })).toBe(true)
        expect(plan.logOnly({ shopLogOnly: false })).toBe(false)
    })

    test("declare Log only on by default, the shop's own rule list and no packages", () => {
        const defs = plan.optionDefs()
        expect(defs.find(d => d.key == "shopLogOnly").default).toBe(true)
        expect(defs.find(d => d.key == "shopRule").selection).toHaveLength(5)
        expect(defs.find(d => d.key == "shopPackages").default).toEqual([])
    })
})

describe("the shops", () => {
    test("each plugin automates one tab of the shop table, and only the Khan tablet tab has a command to send", () => {
        expect(Object.fromEntries(Object.entries(plan.SHOPS).map(([id, shop]) => [id, [shop.plugin, shop.events, shop.priceField, shop.currency, shop.command]]))).toEqual({
            blacksmith: ["eventShopBlacksmith", [116], "costSceatToken", "sceatToken", undefined],
            nomadKhan: ["eventShopNomadKhan", [94], "costKhanTablet", "khanTablet", { BT: 0, TID: 94, KID: 0 }],
            samurai: ["eventShopSamurai", [80], "costSamuraiToken", "samuraiToken", undefined],
        })
    })

    test("a tab gives its plugin a command only once it is trusted for automation, not when only the Store may buy there", () => {
        const table = require("../shopTable.js")
        const withSamurai = trust => loadModule("eventShopPlan.js", {
            extra: { "./shopTable.js": { ...table, tabOf: (id, currency) => ({ ...table.tabOf(id, currency), ...(id == "samurai" && { trust }) }) } },
        }).mod.SHOPS.samurai.command
        expect(withSamurai("store")).toBeUndefined()
        expect(withSamurai("automation")).toEqual({ BT: 0, TID: 80, KID: 0 })
    })
})
