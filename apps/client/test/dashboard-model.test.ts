import { describe, expect, test } from "vitest"
import type { LogActivity, PublicAccount } from "@gge/contracts"
import { accountCardModel, resourceTotals, topAccounts, totalsOf, twinKey } from "../src/dashboard-model.ts"

const account = (id: string, name: string) => ({ id, name }) as PublicAccount
const row = (accountId: string, attacks: number, errors: number, complete = true) => ({ accountId, attacks, errors, attacksComplete: complete, errorsComplete: complete })
const activity: LogActivity = { accounts: [row("a", 5, 1), row("b", 9, 0), row("c", 0, 4), row("d", 5, 0, false)] }

test("totals add up every account, and are a floor when any account's window may be cut", () => {
    expect(totalsOf(activity)).toEqual({ attacks: { count: 19, complete: false }, errors: { count: 5, complete: false } })
    expect(totalsOf({ accounts: [row("a", 2, 3)] })).toEqual({ attacks: { count: 2, complete: true }, errors: { count: 3, complete: true } })
    expect(totalsOf({ accounts: [] })).toEqual({ attacks: { count: 0, complete: true }, errors: { count: 0, complete: true } })
    expect(totalsOf(undefined)).toBeUndefined()
})

test("the top accounts are those that attacked, most first, fewer errors breaking a tie, and the list is cut to the limit", () => {
    const accounts = [account("a", "Ash"), account("b", "Birch"), account("c", "Cedar"), account("d", "Dune"), account("e", "Elm")]
    expect(topAccounts(accounts, activity, 5).map(t => t.account.name)).toEqual(["Birch", "Dune", "Ash"])
    expect(topAccounts(accounts, activity, 2).map(t => t.account.name)).toEqual(["Birch", "Dune"])
    expect(topAccounts(accounts, activity, 5)[1]).toMatchObject({ attacks: 5, errors: 0, complete: false })
    expect(topAccounts(accounts, undefined, 5)).toEqual([])
})

test("coins and rubies add the accounts' last reports, and a figure nobody reported stays empty", () => {
    const reported = (cash: number | null, gold: number | null) => ({ status: { resources: { cash, gold } } }) as PublicAccount
    expect(resourceTotals([reported(100, 5), reported(50, null), { status: null } as PublicAccount])).toEqual({ coins: 150, rubies: 5 })
    expect(resourceTotals([{ status: null } as PublicAccount])).toEqual({ coins: null, rubies: null })
    expect(resourceTotals([reported(0, 0)])).toEqual({ coins: 0, rubies: 0 })
})

const card = (over: Record<string, unknown> = {}) => ({
    id: "a1", name: "Ash", serverId: 7, desiredState: "running", entitled: true, externalEvent: false, isTwin: false, sleepingUntil: null,
    plugins: { attackCastleLords: { enabled: true }, buyTools: { enabled: false }, feast: { enabled: true } },
    status: { actualState: "running", heartbeatAt: new Date("2026-12-08T10:00:00Z"), resources: { attackDailyCount: 84 } },
    ...over,
}) as unknown as PublicAccount

describe("accountCardModel", () => {
    test("a running account shows its plugins on, attacks today and last seen", () => {
        expect(accountCardModel(card(), new Set())).toEqual({
            running: true, pluginsOn: 2, attacksToday: 84, lastSeen: new Date("2026-12-08T10:00:00Z"),
            overPlan: false, attention: false, canStart: true, canTwin: true,
        })
    })

    test("a stopped account that never reported has no figures, not zeros", () => {
        expect(accountCardModel(card({ desiredState: "stopped", status: null }), new Set())).toMatchObject({ running: false, attacksToday: null, lastSeen: null, attention: false })
        expect(accountCardModel(card({ status: { actualState: "running", heartbeatAt: null, resources: { attackDailyCount: null } } }), new Set())).toMatchObject({ attacksToday: null, lastSeen: null })
    })

    test("an account over the plan can't start", () => {
        expect(accountCardModel(card({ entitled: false, desiredState: "stopped" }), new Set())).toMatchObject({ overPlan: true, canStart: false })
    })

    test("an account in a failing state needs attention, unless it is sleeping", () => {
        const failing = { actualState: "crash_loop", heartbeatAt: null, resources: null }
        expect(accountCardModel(card({ status: failing }), new Set()).attention).toBe(true)
        expect(accountCardModel(card({ status: failing, sleepingUntil: new Date() }), new Set()).attention).toBe(false)
    })

    test("an event twin is offered once per name and server, and never for a twin itself", () => {
        const twinned = new Set([twinKey(card())])
        expect(accountCardModel(card(), twinned).canTwin).toBe(false)
        expect(accountCardModel(card({ name: "ASH" }), twinned).canTwin).toBe(false)
        expect(accountCardModel(card({ serverId: 8 }), twinned).canTwin).toBe(true)
        expect(accountCardModel(card({ externalEvent: true }), new Set()).canTwin).toBe(false)
    })
})
