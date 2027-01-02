import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { ACTIONS_KEPT, ATTACKS_KEPT, type BotActionReport, type FeedAction } from "@gge/contracts"
import { createActionFeed, type QueuedLine } from "../src/action-feed.ts"

const T0 = 1_800_000_000_000
const ACCOUNT = "a"

const recalled = (castle: string, at = Date.now()): BotActionReport => ({ kind: "recalled", tag: "autoStation", at, dryRun: false, castle })
const attack = (x: number, tag = "sharedBarronAttackLogic"): BotActionReport => ({ kind: "attackSent", tag, at: Date.now(), dryRun: false, kingdom: 0, x, y: 600, troops: 100, tools: 10 })
const refusal = (error = "LORD_IS_USED") => ({ plugin: "attackKhan", command: "cra", error, at: Date.now() })
const line = (tag: string | null, id?: number): QueuedLine => ({ tag, id })

let writes: { accountId: string; at: number; actions: FeedAction[] }[]
let flushes: number
function feed(options: { intervalMs?: number } = {}) {
    return createActionFeed({
        write: async (accountId, actions) => { writes.push({ accountId, at: Date.now(), actions }) },
        beforeWrite: async () => { flushes++ },
        ...options,
    })
}
const latest = () => writes.at(-1)!.actions

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    writes = []
    flushes = 0
})
afterEach(() => vi.useRealTimers())

describe("an action the bot reports", () => {
    test("is written newest first with the next line its script logs, once the queued lines have their ids", async () => {
        const actions = feed()
        actions.report(ACCOUNT, recalled("Keep"))
        const other = line("attackKhan")
        actions.logged(ACCOUNT, other)
        const its = line("autoStation")
        actions.logged(ACCOUNT, its)
        actions.report(ACCOUNT, attack(610))
        const sent = line("sharedBarronAttackLogic")
        actions.logged(ACCOUNT, sent)
        other.id = 7
        its.id = 8
        sent.id = 9

        await vi.advanceTimersByTimeAsync(1000)
        expect(flushes).toBe(1)
        expect(latest().map(action => [action.kind, action.log])).toEqual([
            ["attackSent", { id: 9, tag: "sharedBarronAttackLogic" }],
            ["recalled", { id: 8, tag: "autoStation" }],
        ])
    })

    test("whose line hasn't come is written without one, and again once it comes", async () => {
        const actions = feed()
        actions.report(ACCOUNT, attack(610))
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest()[0]!.log).toBeNull()

        actions.logged(ACCOUNT, line("sharedBarronAttackLogic", 11))
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest()[0]!.log).toEqual({ id: 11, tag: "sharedBarronAttackLogic" })
    })

    test("isn't given a line its script logs more than a minute later", async () => {
        const actions = feed()
        actions.report(ACCOUNT, attack(610))
        await vi.advanceTimersByTimeAsync(61_000)
        actions.logged(ACCOUNT, line("sharedBarronAttackLogic", 11))
        await vi.advanceTimersByTimeAsync(1000)
        expect(writes).toHaveLength(1)
        expect(latest()[0]!.log).toBeNull()
    })

    test("outlives any number of attacks after it, which only push out older attacks", async () => {
        const actions = feed()
        actions.report(ACCOUNT, recalled("Keep"))
        for (let x = 0; x < ACTIONS_KEPT * 2; x++)
            actions.report(ACCOUNT, attack(x))
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest().filter(action => action.kind === "attackSent")).toHaveLength(ATTACKS_KEPT)
        expect(latest()[0]).toMatchObject({ x: ACTIONS_KEPT * 2 - 1 })
        expect(latest().at(-1)).toMatchObject({ kind: "recalled", castle: "Keep" })
    })

    test(`keeps the ${ACTIONS_KEPT} newest`, async () => {
        const actions = feed()
        for (let x = 0; x < ACTIONS_KEPT + 5; x++)
            actions.report(ACCOUNT, recalled(`Keep ${x}`))
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest()).toHaveLength(ACTIONS_KEPT)
        expect(latest()[0]).toMatchObject({ castle: `Keep ${ACTIONS_KEPT + 4}` })
        expect(latest().at(-1)).toMatchObject({ castle: "Keep 5" })
    })

    test("is added to what an earlier run left", async () => {
        const actions = feed()
        const earlier: FeedAction = { ...recalled("Keep", T0 - 60_000), log: { id: 3, tag: "autoStation" } }
        actions.seed(ACCOUNT, [earlier])
        actions.report(ACCOUNT, attack(610))
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest()).toEqual([expect.objectContaining({ kind: "attackSent", log: null }), earlier])
    })

    test("doesn't let a seed read late replace what this run already did", async () => {
        const actions = feed()
        actions.report(ACCOUNT, attack(610))
        actions.seed(ACCOUNT, [{ ...recalled("Keep", T0 - 60_000), log: null }])
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest().map(action => action.kind)).toEqual(["attackSent"])
    })
})

describe("a refusal from the game", () => {
    test("is written with the line it came with, and repeats in a row are counted on one entry", async () => {
        const actions = feed()
        actions.refused(ACCOUNT, refusal(), line("ggeBot", 20))
        actions.refused(ACCOUNT, refusal(), null)
        actions.refused(ACCOUNT, refusal("NO_FREE_SLOT"), null)
        await vi.advanceTimersByTimeAsync(1000)
        expect(latest()).toEqual([
            { kind: "refused", tag: "attackKhan", at: T0, command: "cra", error: "NO_FREE_SLOT", count: 1, log: null },
            { kind: "refused", tag: "attackKhan", at: T0, command: "cra", error: "LORD_IS_USED", count: 2, log: { id: 20, tag: "ggeBot" } },
        ])
    })
})

describe("writes", () => {
    test("come at most once a second per account, however busy it is, and each account has its own", async () => {
        const actions = feed()
        for (let ms = 0; ms < 10_000; ms += 50) {
            actions.report(ACCOUNT, attack(ms))
            actions.report("b", attack(ms))
            await vi.advanceTimersByTimeAsync(50)
        }
        await vi.advanceTimersByTimeAsync(2000)
        for (const accountId of [ACCOUNT, "b"]) {
            const times = writes.filter(write => write.accountId === accountId).map(write => write.at)
            expect(times.length).toBeGreaterThanOrEqual(9)
            expect(times.length).toBeLessThanOrEqual(11)
            for (let i = 1; i < times.length; i++)
                expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1000)
        }
    })

    test("wait a moment after a quiet spell, so the action's line comes along in the same write", async () => {
        const actions = feed()
        actions.report(ACCOUNT, recalled("Keep"))
        await vi.advanceTimersByTimeAsync(100)
        actions.logged(ACCOUNT, line("autoStation", 5))
        await vi.advanceTimersByTimeAsync(1000)
        expect(writes).toHaveLength(1)
        expect(latest()[0]!.log).toEqual({ id: 5, tag: "autoStation" })
    })

    test("don't happen for a line no action waits for", async () => {
        const actions = feed()
        actions.logged(ACCOUNT, line("autoStation", 5))
        await vi.advanceTimersByTimeAsync(5000)
        expect(writes).toEqual([])
    })

    test("still waiting at shutdown are made at once", async () => {
        const actions = feed()
        actions.report(ACCOUNT, attack(1))
        await actions.flush()
        expect(writes.map(write => write.at)).toEqual([T0])
    })

    test("never pile up behind a slow database: one at a time, each published a second after the one before it finished", async () => {
        const finished: number[] = []
        let inFlight = 0, mostInFlight = 0
        const actions = createActionFeed({
            beforeWrite: async () => {},
            write: async (accountId, list) => {
                mostInFlight = Math.max(mostInFlight, ++inFlight)
                await new Promise(resolve => setTimeout(resolve, Date.now() - T0 < 6000 ? 6000 : 10))
                inFlight--
                finished.push(Date.now())
                writes.push({ accountId, at: Date.now(), actions: list })
            },
        })
        for (let ms = 0; ms < 10_000; ms += 100) {
            actions.report(ACCOUNT, attack(ms))
            await vi.advanceTimersByTimeAsync(100)
        }
        await vi.advanceTimersByTimeAsync(10_000)
        expect(mostInFlight).toBe(1)
        expect(finished.length).toBeLessThanOrEqual(6)
        for (let i = 1; i < finished.length; i++)
            expect(finished[i]! - finished[i - 1]!).toBeGreaterThanOrEqual(1000)
        expect(latest()[0]).toMatchObject({ x: 9900 })
    })

    test("at shutdown wait for the one in flight, then make the one still waiting", async () => {
        let release = () => {}
        const actions = createActionFeed({
            beforeWrite: async () => {},
            write: async (accountId, list) => {
                await new Promise<void>(resolve => { release = resolve })
                writes.push({ accountId, at: Date.now(), actions: list })
            },
        })
        actions.report(ACCOUNT, attack(1))
        await vi.advanceTimersByTimeAsync(1000)
        actions.report(ACCOUNT, attack(2))
        const flushed = actions.flush()
        release()
        await vi.advanceTimersByTimeAsync(0)
        release()
        await flushed
        expect(writes.map(write => write.actions.map(action => action.kind === "attackSent" && action.x))).toEqual([[1], [2, 1]])
    })

    test("go on after one fails", async () => {
        const errors: unknown[] = []
        vi.spyOn(console, "error").mockImplementation((...args) => void errors.push(args))
        let fail = true
        const actions = createActionFeed({
            write: async (accountId, list) => {
                if (fail) { fail = false; throw new Error("db down") }
                writes.push({ accountId, at: Date.now(), actions: list })
            },
            beforeWrite: async () => {},
        })
        actions.report(ACCOUNT, attack(1))
        await vi.advanceTimersByTimeAsync(1000)
        actions.report(ACCOUNT, attack(2))
        await vi.advanceTimersByTimeAsync(1000)
        expect(errors).toHaveLength(1)
        expect(latest().map(action => action.kind === "attackSent" && action.x)).toEqual([2, 1])
    })
})
