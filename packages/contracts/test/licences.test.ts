import { describe, expect, test } from "vitest"
import { coverOf, licenceState, nextLicenceChange } from "../src/index.ts"

const now = new Date("2027-01-10T00:00:00Z")
const day = (n: number) => new Date(now.getTime() + n * 86_400_000)
const licence = (over = {}) => ({ source: "purchase" as const, usedAt: day(-1), startsAt: null, endsAt: null, revokedAt: null, ...over })
const running = licence({ startsAt: day(-1), endsAt: day(27) })
const queued = licence({ startsAt: day(27), endsAt: day(55) })

describe("licenceState", () => {
    test.each([
        ["unused", { usedAt: null }],
        ["waiting", {}],
        ["queued", { startsAt: day(1), endsAt: day(29) }],
        ["running", { startsAt: now, endsAt: day(28) }],
        ["ended", { startsAt: day(-28), endsAt: now }],
        ["cancelled", { startsAt: day(-1), endsAt: day(27), revokedAt: now }],
    ])("%s", (state, over) => expect(licenceState(licence(over), now)).toBe(state))
})

describe("coverOf", () => {
    test("runs to the end of the last licence queued without a gap", () => {
        expect(coverOf([queued, running], now)).toEqual({ waiting: false, endsAt: day(55), isTrial: false })
    })

    test("stops at a cancelled licence and at a gap", () => {
        expect(coverOf([running, { ...queued, revokedAt: now }], now)).toMatchObject({ endsAt: day(27) })
        expect(coverOf([running, licence({ startsAt: day(30), endsAt: day(58) })], now)).toMatchObject({ endsAt: day(27) })
    })

    test("is a trial while the running licence is one", () => {
        expect(coverOf([{ ...running, source: "trial" }, queued], now)).toEqual({ waiting: false, endsAt: day(55), isTrial: true })
    })

    test("waits before the first sign-in", () => {
        expect(coverOf([licence()], now)).toEqual({ waiting: true })
    })

    test("is null with no licence, once time has ended, or when the only licence is cancelled", () => {
        expect(coverOf([], now)).toBeNull()
        expect(coverOf([licence({ startsAt: day(-28), endsAt: now })], now)).toBeNull()
        expect(coverOf([licence({ revokedAt: now })], now)).toBeNull()
    })
})

test("the next change is the nearest start or end still to come, leaving out cancelled licences", () => {
    expect(nextLicenceChange([queued, running, licence({ startsAt: day(1), endsAt: day(29), revokedAt: now })], now)).toEqual(day(27))
    expect(nextLicenceChange([licence()], now)).toBeNull()
})
