import { createRequire } from "node:module"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { RiftStatus } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { riftGame, march, BOSS, OWN, tool } = require("./harness/rift-game.cjs")

const T0 = 1_800_000_000_000
const SECOND = 1000
const MINUTE = 60 * SECOND

beforeEach(() => {
    vi.useFakeTimers({ now: T0 })
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "info").mockImplementation(() => {})
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const run = ms => vi.advanceTimersByTimeAsync(ms)
const sum = slots => slots.reduce((total, [, amount]) => total + amount, 0)
const noBoss = {}

describe("the attacks it sends", () => {
    test("go to the portal the game names, with the troops a level 120 defender allows and no tools", async () => {
        const game = riftGame({ units: [...riftGame().castle.unitInventory, tool(579, 100, { effects: "439&5" })] })
        game.start()
        await run(100)

        const [first] = game.game.sent
        expect(game.game.lookups).toEqual([[43, 0, -1202]])
        expect([first.x, first.y, first.cra.TX, first.cra.TY, first.cra.KID]).toEqual([640, 650, 640, 650, 0])
        expect(first.cra.A).toHaveLength(4)
        expect([first.cra.A[0].L.U, first.cra.A[0].M.U, first.cra.A[0].R.U].map(sum)).toEqual([64, 192, 64])
        expect(sum(first.cra.RW)).toBe(2617)
        expect(first.cra.A.flatMap(wave => [...wave.L.T, ...wave.M.T, ...wave.R.T]).every(([wod]) => wod == -1)).toBe(true)
    })

    test("leave one commander at a time, and the next one leaves a clear landing after the first", async () => {
        const game = riftGame()
        game.start()
        await run(30 * SECOND)

        const times = game.game.sent.map(sent => sent.at - T0)
        expect(times.length).toBeGreaterThan(2)
        expect(times[0]).toBe(0)
        expect(times.slice(1).map((at, i) => at - times[i]).every(gap => gap >= 4 * SECOND)).toBe(true)
        expect(game.game.mostCommandersHeld).toBe(1)
    })

    test("send nothing in log only mode, which looks at the attack screen without opening it", async () => {
        const game = riftGame({ options: { dryRun: true } })
        game.start()
        await run(100)

        expect(game.game.sent).toEqual([])
        expect(game.game.screens.map(([, , context]) => context.dryRun)).toEqual([true])
    })

    test("are the waves the player wrote, minus the tools another boss made", async () => {
        const slot = (item, amount) => ({ item, amount })
        const none = { kind: "preset", preset: 0 }
        const first = {
            kind: "custom", left: { tools: [slot(579, 5), slot(964, 5)], units: [slot(601, 40), null] },
            front: { tools: [null, null, null], units: [null, null, null, null, null, null] }, right: { tools: [null, null], units: [null, null] },
        }
        const waves = { kind: "manual", waves: [first, none, none, none], ast: [null, null, null], rw: [null, null, null, null, null, null, null, null] }
        const units = [...riftGame().castle.unitInventory, tool(579, 100, { effects: "439&5" }), tool(964, 100, { effects: "460&30" })]
        const game = riftGame({ options: { armyMode: "waves", waves }, units })
        game.start()
        await run(100)
        expect(game.game.sent[0].cra.A[0].L).toEqual({ T: [[579, 5], [-1, 0]], U: [[601, 40], [-1, 0]] })

        game.push("bbs", { BID: 2, BLID: 22, BS: 0, HP: 100 })
        await run(10 * SECOND)
        expect(game.game.sent[1].cra.A[0].L.T).toEqual([[-1, 0], [964, 5]])
    })
})

describe("with no boss up", () => {
    test("it waits, says so, and sends as soon as a boss comes up", async () => {
        const game = riftGame()
        game.start({ BSE: noBoss })
        await run(5 * MINUTE)

        expect(game.game.sent).toEqual([])
        expect(game.pills().at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusRiftNoBoss" })

        game.push("bbs", BOSS)
        await run(100)
        expect(game.game.sent).toHaveLength(1)
        expect(game.pills().at(-1)).toMatchObject({ state: "running" })
    })

    test("it stops sending when the boss goes down and goes on with the next", async () => {
        const game = riftGame()
        game.start()
        await run(100)
        game.push("bbs", {})
        const before = game.game.sent.length
        await run(5 * MINUTE)
        expect(game.game.sent).toHaveLength(before)

        game.push("bbs", { BID: 2, BLID: 22, BS: 0, HP: 100 })
        await run(10 * SECOND)
        expect(game.game.sent.length).toBeGreaterThan(before)
    })

    test("each wait for the next boss ends with the wait: none is left behind", async () => {
        const game = riftGame()
        game.start({ BSE: noBoss })
        await run(60 * MINUTE)
        expect(game.mod.waiting()).toBe(1)

        game.push("bbs", BOSS)
        await run(100)
        expect(game.mod.waiting()).toBeLessThanOrEqual(1)
    })
})

describe("the portal", () => {
    test("is looked up once for a boss, again after a refusal that says it is gone, and for a new boss", async () => {
        let refuse = false
        const game = riftGame({ refuse: () => refuse ? (refuse = false, "ATTACK_SCREEN_REFUSED") : undefined })
        game.start()
        await run(20 * SECOND)
        expect(game.game.sent.length).toBeGreaterThan(2)
        expect(game.game.lookups).toHaveLength(1)

        refuse = true
        await run(2 * MINUTE)
        expect(game.game.refused).toEqual(["ATTACK_SCREEN_REFUSED"])
        expect(game.game.lookups).toHaveLength(2)

        game.push("bbs", {})
        game.push("bbs", { BID: 3, BLID: 41, BS: 0, HP: 100 })
        await run(2 * MINUTE)
        expect(game.game.lookups).toHaveLength(3)
    })

    test("missing from the map is said once and tried again later", async () => {
        const game = riftGame({ portal: null })
        game.start()
        await run(11 * MINUTE)

        expect(game.game.sent).toEqual([])
        expect(game.game.lookups).toHaveLength(2)
        expect(console.warn).toHaveBeenCalledTimes(1)
        expect(console.warn).toHaveBeenCalledWith("riftPortalNotFound")
        expect(game.pills().at(-1)).toMatchObject({ reasonKey: "statusRiftPortalNotFound", params: { minutes: 10 } })
    })
})

describe("the wait for a clear landing", () => {
    const commander9Travel50s = march({ id: 1, ownerID: OWN, lordID: 9, arrivesAt: T0 + 5 * SECOND })

    test("is over before the plugin takes a commander, so none is held while it waits", async () => {
        const game = riftGame({ movements: [commander9Travel50s, march({ id: 2, arrivesAt: T0 + 51 * SECOND })] })
        game.start()
        await run(4 * SECOND)
        expect(game.game.taken).toEqual([])

        await run(2 * SECOND)
        expect(game.game.taken.map(at => at - T0)).toEqual([5 * SECOND])
        expect(game.game.sent.map(sent => sent.at - T0)).toEqual([5 * SECOND])
    })

    test("holds a commander at most 8 seconds after the plugin took one, however long the others keep landing", async () => {
        const others = Array.from({ length: 60 }, (_, i) => march({ id: 10 + i, arrivesAt: T0 + 50 * SECOND + i * 3 * SECOND }))
        const game = riftGame({ movements: [commander9Travel50s, ...others] })
        game.start()
        await run(2 * MINUTE)

        const [taken] = game.game.taken
        const [sent] = game.game.sent
        expect(taken - T0).toBe(MINUTE)
        expect(sent.at - taken).toBe(8 * SECOND)
    })

    test("is skipped for a commander whose travel time is not known yet", async () => {
        const game = riftGame({ movements: [march({ id: 2, arrivesAt: T0 + 50 * SECOND })] })
        game.start()
        await run(100)
        expect(game.game.sent.map(sent => sent.at - T0)).toEqual([0])
    })
})

describe("a stop and a start while it waits", () => {
    test("leave one attack loop, not two", async () => {
        const game = riftGame({ commanders: 3 })
        game.start({ BSE: noBoss })
        await run(30 * SECOND)

        game.stop()
        game.start({ BSE: noBoss })
        await run(30 * SECOND)
        game.push("bbs", BOSS)
        await run(60 * SECOND)

        expect(game.game.sent.length).toBeGreaterThan(2)
        expect(game.game.mostCommandersHeld).toBe(1)
    })

    test("send nothing while the event is closed, and go on when it opens again", async () => {
        const game = riftGame()
        game.start()
        await run(100)
        game.stop()
        const before = game.game.sent.length
        await run(10 * MINUTE)
        expect(game.game.sent).toHaveLength(before)
        expect(game.pills().at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusEventClosed" })
        expect(game.cards().at(-1)).toBeNull()

        game.start()
        await run(100)
        expect(game.game.sent.length).toBeGreaterThan(before)
        expect(game.game.mostCommandersHeld).toBe(1)
    })
})

describe("the card it reports", () => {
    test("names the boss, its health, the player's points and the whole reward ladder, and only when something changed", async () => {
        const game = riftGame()
        game.start({ BSE: { BID: 1, BLID: 3, BS: 2, HP: 88.4 }, BLPP: 20 })
        await run(100)

        const card = game.cards().at(-1)
        expect(RiftStatus.safeParse(card).success).toBe(true)
        expect(card).toMatchObject({ bossId: 1, active: true, level: 3, health: 88.4, points: 20, needed: 60, onlyLevelRewards: false })
        expect(card.levels.map(level => level.level)).toEqual([1, 2, 3, 4, 9])
        expect(card.levels[2]).toEqual({ level: 3, minPoints: 60, riftCoins: 100, troops: 68_000, lootBox: true })

        const posted = game.cards().length
        game.push("bbs", { BID: 1, BLID: 3, BS: 2, HP: 88.4 })
        expect(game.cards()).toHaveLength(posted)

        game.push("pep", { EID: 133, BLPP: 35 })
        game.push("pep", { EID: 999, BLPP: 99 })
        expect(game.cards().at(-1)).toMatchObject({ points: 35 })
        game.push("bbs", { BID: 1, BLID: 3, BS: 3, HP: 80 })
        expect(game.cards().at(-1)).toMatchObject({ health: 80 })
    })

    test("is none once the event is over, and is kept, not active, after the boss goes down", async () => {
        const game = riftGame()
        game.start()
        game.push("bbs", {})
        expect(game.cards().at(-1)).toMatchObject({ bossId: 1, active: false })
        game.stop()
        expect(game.cards().at(-1)).toBeNull()
    })
})

describe("with level rewards only on", () => {
    const options = { riftOnlyLevelRewards: true }

    test("it stops sending once the points cover the level, says so, and goes on at the next level", async () => {
        const game = riftGame({ options })
        game.start({ BSE: { BID: 1, BLID: 2, BS: 0, HP: 100 }, BLPP: 5 })
        await run(100)
        expect(game.game.sent).toHaveLength(1)
        expect(game.cards().at(-1)).toMatchObject({ onlyLevelRewards: true })

        game.push("pep", { EID: 133, BLPP: 15 })
        await run(10 * MINUTE)
        expect(game.game.sent).toHaveLength(1)
        expect(game.pills().at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusRiftLevelRewards", params: { points: 15, needed: 15 } })
        expect(console.log).toHaveBeenCalledWith("riftLevelRewardsReached", "15/15")

        game.push("bbs", { BID: 1, BLID: 3, BS: 0, HP: 100 })
        game.push("pep", { EID: 133, BLPP: 0 })
        await run(10 * SECOND)
        expect(game.game.sent.length).toBeGreaterThan(1)
    })

    test("it counts an attack on its way as worth what the last landing brought, until it lands", async () => {
        const game = riftGame({ options })
        game.start({ BSE: { BID: 1, BLID: 2, BS: 0, HP: 100 }, BLPP: 5 })
        await run(100)
        expect(game.game.sent).toHaveLength(1)

        game.push("pep", { EID: 133, BLPP: 10 })
        await run(40 * SECOND)
        expect(game.game.sent).toHaveLength(1)

        await run(20 * SECOND)
        expect(game.game.sent.length).toBeGreaterThan(1)
    })

    test("it sends on, with the box off, past the level's points", async () => {
        const game = riftGame()
        game.start({ BSE: { BID: 1, BLID: 2, BS: 0, HP: 100 }, BLPP: 500 })
        await run(10 * SECOND)
        expect(game.game.sent.length).toBeGreaterThan(1)
    })
})

describe("what the game refuses", () => {
    test("a castle Auto Station has locked is not tried again until it is unlocked", async () => {
        const game = riftGame({ screen: async () => { throw "CASTLE_LOCKED" } })
        game.start()
        await run(4 * MINUTE)

        expect(game.game.screens).toHaveLength(1)
        expect(game.game.unlockWaits).toBe(1)
        expect(game.game.commandersHeld).toBe(0)
    })

    test("no more troops waits for an army to come home, then sends again", async () => {
        let refuse = "NO_MORE_TROOPS"
        const game = riftGame({ refuse: () => refuse ? (refuse = undefined, "NO_MORE_TROOPS") : undefined })
        game.start()
        await run(6 * MINUTE)

        expect(game.game.troopsWaits).toBe(1)
        expect(game.game.sent.length).toBeGreaterThan(0)
        expect(game.game.commandersHeld).toBe(0)
    })

    test("too few coins shows in the status while it waits", async () => {
        const game = riftGame({ refuse: () => "NOT_ENOUGH_CURRENCY1" })
        game.start()
        await run(MINUTE)
        expect(game.pills().at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusAttackNoCoins", params: { minutes: 10 } })
    })

    test("a refusal it does not know stops the plugin and shows what it was", async () => {
        const game = riftGame({ refuse: () => "SOMETHING_NEW" })
        game.start()
        await run(10 * MINUTE)

        expect(game.game.refused).toEqual(["SOMETHING_NEW"])
        expect(game.pills().at(-1)).toMatchObject({ state: "error", reasonKey: "statusRiftRefused", params: { reason: "SOMETHING_NEW" } })
        expect(game.game.commandersHeld).toBe(0)
    })
})
