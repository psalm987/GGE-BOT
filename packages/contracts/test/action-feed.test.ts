import { describe, expect, test } from "vitest"
import { ACTIONS_KEPT, BotActionReport, FeedAction } from "../src/action-feed.ts"
import { BotStatus } from "../src/schemas.ts"

const at = 1_800_000_000_000
const attack = { kind: "attackSent", tag: "sharedBarronAttackLogic", at, kingdom: 0, x: 610, y: 600, troops: 320, tools: 40 }

describe("what a worker reports the bot just did", () => {
    test.each([
        ["an attack sent", attack],
        ["troops stationed", { kind: "stationed", tag: "autoStation", at, castle: "Ada's Keep", destination: "Ally Hold 12:34" }],
        ["troops recalled", { kind: "recalled", tag: "autoStation", at, castle: "Ada's Keep" }],
        ["gates bought", { kind: "gatesBought", tag: "autoStation", at, castle: "Ada's Keep", rubies: 1500 }],
        ["an event shop purchase", { kind: "bought", tag: "eventShops", at, shop: "eventShop", plugin: "eventShopNomadKhan", item: null, amount: 3, cost: 900 }],
        ["an overseer bought", { kind: "bought", tag: "overseers", at, shop: "overseer", plugin: null, item: "overseerCoins", amount: 1, cost: 250 }],
    ])("reads %s, not a dry run unless it says so", (_, report) => {
        expect(BotActionReport.parse(report)).toEqual({ ...report, dryRun: false })
    })

    test("keeps a dry run's flag", () => {
        expect(BotActionReport.parse({ ...attack, dryRun: true }).dryRun).toBe(true)
    })

    test.each([
        ["a kind the feed can't name", { ...attack, kind: "attackPlanned" }],
        ["an attack without its target", { ...attack, x: undefined }],
        ["a negative troop count", { ...attack, troops: -1 }],
        ["a shop the feed can't name", { kind: "bought", tag: "eventShops", at, shop: "market", plugin: null, item: null, amount: 1, cost: 1 }],
        ["a refusal, which only the runner writes", { kind: "refused", tag: "attack", at, command: "cra", error: "LORD_IS_USED", count: 1 }],
    ])("is refused for %s", (_, bad) => {
        expect(BotActionReport.safeParse(bad).success).toBe(false)
    })
})

describe("an entry of the live map's feed", () => {
    test("carries its log line, or none", () => {
        const linked = { ...attack, dryRun: false, log: { id: 42, tag: "sharedBarronAttackLogic" } }
        expect(FeedAction.parse(linked)).toEqual(linked)
        expect(FeedAction.parse({ ...attack, log: null }).log).toBeNull()
    })

    test("can be a refusal the game sent, counted when it repeats", () => {
        const refusal = { kind: "refused", tag: "attack", at, command: "cra", error: "LORD_IS_USED", count: 3, log: null }
        expect(FeedAction.parse(refusal)).toEqual(refusal)
    })

    test("is refused without its log field", () => {
        expect(FeedAction.safeParse(attack).success).toBe(false)
    })
})

describe("the feed in a status", () => {
    const status = { actualState: "running", heartbeatAt: null, lastError: null, bannedUntil: null }

    test("is empty for a runner older than the feed", () => {
        expect(BotStatus.parse(status).actions).toEqual([])
    })

    test(`holds at most ${ACTIONS_KEPT} entries`, () => {
        const entry = { ...attack, dryRun: false, log: null }
        expect(BotStatus.safeParse({ ...status, actions: Array(ACTIONS_KEPT).fill(entry) }).success).toBe(true)
        expect(BotStatus.safeParse({ ...status, actions: Array(ACTIONS_KEPT + 1).fill(entry) }).success).toBe(false)
    })
})
