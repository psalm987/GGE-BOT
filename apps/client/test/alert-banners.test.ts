import { describe, expect, test } from "vitest"
import type { Alerts } from "@gge/contracts"
import { bannerModels, formatWhen, timeLeft } from "../src/alert-banners.ts"

const now = new Date("2026-11-17T12:00:00Z")
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const none: Alerts = { ending: null, noLicence: null, overLimit: null, points: null, blockedPlugins: [], announcements: [] }
const announcement = (id: string, severity: "info" | "warning" | "critical") =>
    ({ id, severity, title: id, body: "", linkUrl: null, dismissible: true, startsAt: now })

test("the last day counts down in hours, never zero", () => {
    expect(timeLeft(new Date(now.getTime() + 3 * DAY), 3, now)).toEqual({ unit: "days", count: 3 })
    expect(timeLeft(new Date(now.getTime() + 4.2 * HOUR), 1, now)).toEqual({ unit: "hours", count: 5 })
    expect(timeLeft(new Date(now.getTime() + 60_000), 1, now)).toEqual({ unit: "hours", count: 1 })
})

describe("which banners show", () => {
    test("each plugin an admin turned off shows with its reason, inside an account too", () => {
        const alerts: Alerts = { ...none, blockedPlugins: [{ key: "feast", reason: "Being fixed" }, { key: "tax", reason: "Later" }] }
        for (const scope of ["accounts", "account"] as const)
            expect(bannerModels(alerts, [], now, scope)).toEqual([
                { id: "blocked-feast", severity: "warning", kind: "blockedPlugin", plugin: "feast", reason: "Being fixed" },
                { id: "blocked-tax", severity: "warning", kind: "blockedPlugin", plugin: "tax", reason: "Later" },
            ])
    })

    test("nothing to say, nothing shown", () => {
        expect(bannerModels(none, [], now)).toEqual([])
        expect(bannerModels(undefined, [], now)).toEqual([])
    })

    const ending = (daysLeft: number, isTrial = false): Alerts => ({
        ...none, ending: { daysLeft, accounts: [{ id: "a", name: "Knight", endsAt: new Date(now.getTime() + daysLeft * DAY), isTrial }, { id: "b", name: "Rook", endsAt: new Date(now.getTime() + 3 * DAY), isTrial: false }] },
    })

    test("time that ends soon is a warning, and critical on its last day, about the account that ends first", () => {
        expect(bannerModels(ending(2, true), [], now)).toMatchObject([{ kind: "ending", severity: "warning", isTrial: true, accounts: [{ name: "Knight" }, { name: "Rook" }], left: { unit: "days", count: 2 } }])
        expect(bannerModels(ending(1), [], now)).toMatchObject([{ kind: "ending", severity: "critical", isTrial: false, left: { unit: "hours", count: 24 } }])
    })

    test("no licence on any account is critical and says how many are unused", () => {
        expect(bannerModels({ ...none, noLicence: { unused: 2 } }, [], now)).toEqual([{ id: "licence", severity: "critical", kind: "noLicence", unused: 2 }])
    })

    test("over the limit counts the accounts stopped", () => {
        expect(bannerModels({ ...none, overLimit: { limit: 1, counted: 3 } }, [], now)).toMatchObject([{ kind: "overLimit", stopped: 2, limit: 1 }])
    })

    test("most urgent first, then licences, accounts, announcements and points in that order", () => {
        const alerts: Alerts = {
            ...ending(3),
            overLimit: { limit: 1, counted: 2 },
            points: { balance: 9, cost: 8 }, blockedPlugins: [],
            announcements: [announcement("down", "critical"), announcement("news", "info")],
        }
        expect(bannerModels(alerts, [{ id: "a1", name: "Ironhold" }], now).map(b => b.id))
            .toEqual(["down", "licence", "over-limit", "attention", "news", "points"])
    })

    test("inside one account's Command Center the banners about the whole account list stay out", () => {
        const alerts: Alerts = { ...none, overLimit: { limit: 1, counted: 2 }, noLicence: { unused: 0 } }
        expect(bannerModels(alerts, [{ id: "a1", name: "Ironhold" }], now, "account").map(b => b.kind)).toEqual(["noLicence"])
    })
})

describe("dates in the viewer's language and time zone", () => {
    test("this year's date leaves the year off", () => {
        expect(formatWhen(new Date("2026-11-20T13:02:00Z"), "en-GB", now, { timeZone: "Europe/Berlin" })).toBe("20 Nov, 14:02")
    })

    test("next year's date says the year", () => {
        expect(formatWhen(new Date("2027-01-08T00:00:00Z"), "en-GB", now, { timeZone: "Europe/Berlin" })).toBe("8 Jan 2027, 01:00")
    })

    test("a date alone, with no time", () => {
        expect(formatWhen(new Date("2026-11-08T00:00:00Z"), "en-GB", now, { time: false, timeZone: "UTC" })).toBe("8 Nov")
    })

    test("another language's own format", () => {
        expect(formatWhen(new Date("2026-11-20T13:02:00Z"), "de", now, { timeZone: "UTC" })).toBe("20. Nov., 13:02")
    })
})
