import { describe, expect, test } from "vitest"
import type { Licence } from "@gge/contracts"
import { accountsWithoutTime, codeComplete, codesCsv, groupLicences, maskCode, pointsStanding, returnState, unusedKinds } from "../src/licence-model.ts"

describe("the code field", () => {
    test.each([
        ["", ""],
        ["g", "G"],
        ["gge", "GGE"],
        ["GGE-", "GGE"],
        ["gge-ab", "GGE-AB"],
        ["abcd2345", "GGE-ABCD-2345"],
        [" gge abcd 2345 wxyz ", "GGE-ABCD-2345-WXYZ"],
        ["GGE-ABCD-2345-WXYZ-EXTRA", "GGE-ABCD-2345-WXYZ"],
        ["abcd-2345-wxyz", "GGE-ABCD-2345-WXYZ"],
    ])("%j shows as %j", (typed, shown) => {
        expect(maskCode(typed)).toBe(shown)
    })

    test("only a whole code is complete", () => {
        expect(codeComplete("GGE-ABCD-2345-WXYZ")).toBe(true)
        expect(codeComplete("GGE-ABCD-2345-WXY")).toBe(false)
    })
})

describe("points against the redeem cost", () => {
    test("short of the cost says how many more", () => {
        expect(pointsStanding(6, 8)).toEqual({ canRedeem: false, toward: 6, why: "short", needed: 2 })
    })

    test("at or over the cost can redeem", () => {
        expect(pointsStanding(9, 8)).toEqual({ canRedeem: true, toward: 8 })
    })

    test("below zero after a refund says so and fills nothing", () => {
        expect(pointsStanding(-3, 8)).toEqual({ canRedeem: false, toward: 0, why: "negative", needed: 11 })
    })
})

const licence = (id: string, over: Partial<Licence> = {}): Licence => ({
    id, source: "purchase", state: "unused", days: 28, usable: true, code: null, accountId: null, givenTo: null,
    startsAt: null, endsAt: null, createdAt: new Date("2026-11-01T10:00:00Z"), ...over,
})

describe("the player's licences", () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day))
    const licences = [
        licence("ended", { state: "ended", usable: false, accountId: "a", startsAt: at(1), endsAt: at(2) }),
        licence("queued", { state: "queued", usable: false, accountId: "a", startsAt: at(20), endsAt: at(28) }),
        licence("bought"),
        licence("given", { state: "running", usable: false, givenTo: "friend" }),
        licence("running", { state: "running", usable: false, accountId: "a", startsAt: at(2), endsAt: at(20) }),
        licence("trial", { source: "trial", days: 7, createdAt: at(5) }),
        licence("gift", { source: "admin", days: 7, createdAt: at(6) }),
        licence("bought2", { createdAt: at(3) }),
        licence("waiting", { state: "waiting", usable: false, accountId: "b" }),
        // Entered by a friend, whose account couldn't keep it: theirs to use, not the buyer's.
        licence("friends", { usable: false, givenTo: "friend" }),
    ]

    test("are grouped into those to use, those on accounts in the order they run, and the rest", () => {
        const { unused, onAccounts, past } = groupLicences(licences)
        expect(unused.map(l => l.id)).toEqual(["trial", "gift", "bought", "bought2"])
        expect(onAccounts.map(l => l.id)).toEqual(["running", "queued", "waiting"])
        expect(past.map(l => l.id)).toEqual(["ended", "given", "friends"])
    })

    test("alike ones are one choice, the trial first and the oldest of each used first", () => {
        expect(unusedKinds(licences)).toEqual([
            { licenceId: "trial", source: "trial", days: 7, count: 1 },
            { licenceId: "gift", source: "admin", days: 7, count: 1 },
            { licenceId: "bought", source: "purchase", days: 28, count: 2 },
        ])
    })

    test("are offered to accounts with no time and none waiting, and not to a twin, which shares its main's", () => {
        const accounts = [
            { id: "none", licence: null, isTwin: false }, { id: "twin", licence: null, isTwin: true },
            { id: "waiting", licence: { waiting: true as const }, isTwin: false }, { id: "until", licence: { waiting: false as const, endsAt: at(9), isTrial: false }, isTwin: false },
        ]
        expect(accountsWithoutTime(accounts).map(a => a.id)).toEqual(["none"])
    })

    test("codes download as CSV with every field quoted", () => {
        expect(codesCsv([licence("a", { code: "GGE-AAAA-BBBB-CCCC" })], ["Code", "Days", "Bought \"at\""]).split("\r\n"))
            .toEqual(["\"Code\",\"Days\",\"Bought \"\"at\"\"\"", "\"GGE-AAAA-BBBB-CCCC\",\"28\",\"2026-11-01T10:00:00.000Z\"", ""])
    })
})

describe("what the return page says", () => {
    test.each([
        [{ status: "paid", delivered: { licences: 5, points: 5 } }, "delivered"],
        [{ status: "paid", delivered: null }, "waiting"],
        [{ status: "pending", delivered: null }, "waiting"],
        [{ status: "failed", delivered: null }, "failed"],
        [{ status: "refunded", delivered: null }, "refunded"],
    ] as const)("%j reads %s", (outcome, state) => {
        expect(returnState(outcome)).toBe(state)
    })
})
