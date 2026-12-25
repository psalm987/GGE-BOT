import { createRequire } from "node:module"
import { EventEmitter } from "node:events"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { runEvent } = require("./harness/event-bots.cjs")
const { melee, ranged } = require("./harness/army-bots.cjs")

const MINUTE = 60_000
const PLAYER = 7

describe("the runs under way", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    /** The runs of the nomad advisor, against a game whose `aao` says `alive()` commanders are in a run. */
    function world({ alive = () => 1 } = {}) {
        const bot = fakeBot()
        bot.playerInfo.playerID = PLAYER
        const record = bot.sendXT
        bot.sendXT = async (cmd, params) => {
            await record(cmd, params)
            const C = alive()
            if (C !== undefined)
                setTimeout(() => bot.xtHandler.emit(cmd, { AAT: 1, C }, 0), 100)
        }
        const movementEvents = new EventEmitter()
        const protocols = { movementEvents, activeEvent: () => undefined, resources: {} }
        const { advisorRuns, ADVISORS } = loadModule("advisor.js", { bot, extra: { protocols, "protocols.js": protocols } }).mod
        const kept = [], repeats = []
        const runs = advisorRuns(ADVISORS.nomad, 27, { keepBusy: (lordID, until) => kept.push({ lordID, until }), onRepeat: (area, { number }) => repeats.push(number) })
        const camp = { type: 27, x: 110, y: 105 }
        const move = (number, { home = false, last = false, lordID = 9, type = 1 } = {}) => ({
            advisor: { type, number, count: 3, last }, lord: { lordID }, totalTime: MINUTE, endsAt: Date.now() + MINUTE,
            owner: { ownerID: home ? -1 : PLAYER }, targetOwner: { ownerID: home ? PLAYER : -1 }, ...(home ? { sourceAttack: camp } : { targetAttack: camp }),
        })
        const asked = () => bot.sent.filter(([cmd]) => cmd == "aao").length
        return { runs, camp, movementEvents, move, kept, repeats, asked }
    }

    test("a run holds its camp until the last army is home, and each repeat counts once", async () => {
        const { runs, camp, movementEvents, move, repeats, asked } = world()
        for (const number of [1, 2, 3]) {
            const out = move(number, { last: number == 3 })
            movementEvents.emit("outgoing", out)
            movementEvents.emit("outgoing", out)
            await vi.advanceTimersByTimeAsync(MINUTE)
            const home = move(number, { home: true, last: number == 3 })
            movementEvents.emit("outgoing", home)
            await vi.advanceTimersByTimeAsync(MINUTE)
            expect(runs.on(camp)).toBe(1)
            movementEvents.emit("return", home)
        }
        expect(runs.on(camp)).toBe(0)
        expect(repeats).toEqual([2, 3])
        expect(asked()).toBe(0)
    })

    test("while the game waits between two attacks, the camp and its commander stay taken", async () => {
        const { runs, camp, movementEvents, move, kept, asked } = world({ alive: () => 1 })
        movementEvents.emit("outgoing", move(1))
        for (let minute = 0; minute < 30; minute++) {
            await vi.advanceTimersByTimeAsync(MINUTE)
            expect(runs.on(camp)).toBe(1)
            expect(kept.at(-1).until).toBeGreaterThan(Date.now())
        }
        expect(asked()).toBeGreaterThan(2)
        expect(asked()).toBeLessThan(12)
    })

    test("a run whose army is lost gives the camp back once the game says no commander is in a run", async () => {
        const { runs, camp, movementEvents, move } = world({ alive: () => 0 })
        movementEvents.emit("outgoing", move(1))
        await vi.advanceTimersByTimeAsync(2.5 * MINUTE)
        expect(runs.on(camp)).toBe(1)
        await vi.advanceTimersByTimeAsync(1.5 * MINUTE)
        expect(runs.on(camp)).toBe(0)
    })

    test("a game that never answers doesn't keep a camp for good", async () => {
        const { runs, camp, movementEvents, move } = world({ alive: () => undefined })
        movementEvents.emit("outgoing", move(1))
        await vi.advanceTimersByTimeAsync(60 * MINUTE)
        expect(runs.on(camp)).toBe(1)
        await vi.advanceTimersByTimeAsync(75 * MINUTE)
        expect(runs.on(camp)).toBe(0)
    })

    test("two commanders' runs on one camp are counted and end apart", async () => {
        const { runs, camp, movementEvents, move, repeats, asked } = world({ alive: () => 2 })
        for (const number of [1, 2])
            for (const lordID of [9, 10])
                movementEvents.emit("outgoing", move(number, { lordID }))
        expect(repeats).toEqual([2, 2])
        expect([runs.on(camp), runs.left()]).toEqual([2, 2])
        movementEvents.emit("return", move(3, { home: true, last: true, lordID: 9 }))
        expect([runs.on(camp), runs.left()]).toEqual([1, 1])
        expect(asked()).toBe(0)
    })

    test("when the game says one of two late runs is over, the most overdue one ends", async () => {
        const { runs, camp, movementEvents, move } = world({ alive: () => 1 })
        movementEvents.emit("outgoing", { ...move(1, { lordID: 9 }), endsAt: Date.now() + MINUTE + 5_000 })
        movementEvents.emit("outgoing", { ...move(2, { lordID: 10 }), endsAt: Date.now() + MINUTE })
        await vi.advanceTimersByTimeAsync(4 * MINUTE)
        expect([runs.on(camp), runs.left()]).toEqual([1, 2])
    })

    test("another advisor's run is none of its own", () => {
        const { runs, movementEvents, move } = world()
        movementEvents.emit("outgoing", move(1, { type: 2 }))
        expect(runs.size()).toBe(0)
    })
})

const inventory = () => [melee(601, 100_000, { meleeAttack: "90" }), ranged(603, 100_000, { rangeAttack: "80" })]
const items = { eventAutoScalingCamps: [{ eventAutoScalingCampID: 5, camplevel: "50" }] }

describe.each([["attackNomads", 27, 1, 77, "nomadAdvisorToken"], ["attackSamurai", 29, 2, 78, "samuraiAdvisorToken"]])("%s with the advisor", (plugin, type, AAT, ACI, token) => {
    const camp = (x, y, wait = 0) => ({ type, x, y, extraData: [0, 0, wait, 0, 0, 5, 0], timeSinceRequest: Date.now() })
    const run = (options, { AAA = 1, start, ...game } = {}) => runEvent(plugin, { commanderWhiteList: "1-99", campAdvisor: true, ...options },
        { inventory: inventory(), items, start: { EDID: 3, RS: 86_400, ACI, AAF: 0, AAA, ...start }, ...game })
    const lengths = sent => sent.map(cra => [cra.TX, cra.AAT, cra.AAC, cra.AASM])
    const lines = () => {
        const said = []
        for (const level of ["log", "warn"])
            vi.spyOn(console, level).mockImplementation((...parts) => said.push(parts[0]))
        return said
    }
    afterEach(() => vi.restoreAllMocks())

    test("off by default: a plain attack, also while the advisor is active", async () => {
        const { cra } = await run({ campAdvisor: undefined }, { areas: [camp(110, 105)] })
        expect(cra.AAC).toBeUndefined()
    })

    test("a camp gets as many runs as commanders may share it, then the next camp, with no skips", async () => {
        const { sent, skipped, stationed, statuses } = await run({ campAdvisorAttacks: 5, campAdvisorCommanders: 1 }, { areas: [camp(110, 105), camp(120, 100)], sends: 3 })
        expect(lengths(sent)).toEqual([[110, AAT, 5, 1], [120, AAT, 5, 1]])
        expect(skipped).toEqual([])
        expect(stationed.length).toBeGreaterThan(0)
        expect(statuses.at(-1)).toMatchObject({ state: "running", reasonKey: "statusCampAdvisor", params: { x: 120, y: 100, number: 1, count: 5, attacks: 2 } })
    })

    test.each([[undefined, 2], [1, 1], [3, 3]])("on the one camp the player entered, a limit of %s commanders starts %s runs", async (campAdvisorCommanders, runs) => {
        const options = { targetMode: 2, targetX: 110, targetY: 105, campAdvisorAttacks: 9999, campAdvisorCommanders }
        const { sent, stationed } = await run(options, { areas: [camp(110, 105), camp(120, 100)], sends: 5 })
        expect(lengths(sent)).toEqual(Array(runs).fill([110, AAT, 9999, 0]))
        expect(new Set(stationed.map(({ lordID }) => lordID)).size).toBe(runs)
    })

    test("after a restart, a run already on its way leaves room for more commanders", async () => {
        const march = { owner: { ownerID: undefined }, targetOwner: { ownerID: -1 }, kingdomID: 0, targetAttack: camp(110, 105), arrivesAt: Date.now() + 4 * MINUTE, advisor: { type: AAT, number: 20, count: 9999 } }
        const { sent } = await run({ targetMode: 2, targetX: 110, targetY: 105, campAdvisorCommanders: 3 }, { areas: [camp(110, 105)], movements: [march] })
        expect(lengths(sent)).toEqual([[110, AAT, 25, 1]])
    })

    test("a second run the game refuses leaves the first one and the plugin going", async () => {
        lines()
        vi.spyOn(console, "error").mockImplementation(() => {})
        let asked = 0
        const { sent, refused } = await run({ targetMode: 2, targetX: 110, targetY: 105 }, { areas: [camp(110, 105)], sends: 4, sendRefusal: () => ++asked == 2 ? "AREA_NOT_ATTACKABLE" : undefined })
        expect(lengths(sent)).toEqual([[110, AAT, 25, 1]])
        expect(refused).toEqual(["AREA_NOT_ATTACKABLE"])
        expect(console.error).not.toHaveBeenCalled()
    })

    test("a camp one of the bot's plain attacks heads for gets no run", async () => {
        const bots = { owner: { ownerID: undefined }, targetOwner: { ownerID: -1 }, kingdomID: 0, targetAttack: camp(110, 105) }
        const { sent } = await run({}, { areas: [camp(110, 105), camp(120, 100)], movements: [bots] })
        expect(lengths(sent)).toEqual([[120, AAT, 25, 1]])
    })

    test("a run over 25 asks for no reports, and the attacks per run cut it short", async () => {
        expect(lengths((await run({ campAdvisorAttacks: 40 }, { areas: [camp(110, 105)] })).sent)).toEqual([[110, AAT, 40, 0]])
        const { sent } = await run({ campAdvisorAttacks: 40, attacksPerRun: 10 }, { areas: [camp(110, 105), camp(120, 100)], sends: 2 })
        expect(lengths(sent)).toEqual([[110, AAT, 10, 1]])
    })

    test("an advisor that isn't active leaves plain attacks and spends no token unless told to", async () => {
        const said = lines()
        const { sent, frames } = await run({}, { AAA: 0, resources: { [token]: 1 }, areas: [camp(110, 105)] })
        expect(sent[0].AAC).toBeUndefined()
        expect(frames.filter(([cmd]) => cmd == "aa")).toEqual([])
        expect(said.filter(line => line == "campAdvisorInactive")).toHaveLength(1)
    })

    test("with leave to, it activates the advisor once and starts a run", async () => {
        const said = lines()
        const { sent, frames } = await run({ campAdvisorActivate: true }, { AAA: 0, resources: { [token]: 1 }, areas: [camp(110, 105), camp(120, 100)], sends: 2, answer: cmd => cmd == "aa" ? [{ AAT }, 0] : undefined })
        expect(frames.filter(([cmd]) => cmd == "aa")).toHaveLength(1)
        expect(sent.map(cra => cra.AAC)).toEqual([25, 25])
        expect(said).toContain("campAdvisorActivated")
    })

    test("a refused activation is asked for once, and the attacks go on without it", async () => {
        const said = lines()
        const { sent, frames } = await run({ campAdvisorActivate: true }, { AAA: 0, resources: { [token]: 1 }, areas: [camp(110, 105), camp(120, 100)], sends: 2, answer: cmd => cmd == "aa" ? [{}, 5] : undefined })
        expect(frames.filter(([cmd]) => cmd == "aa")).toHaveLength(1)
        expect(sent.map(cra => cra.AAC)).toEqual([undefined, undefined])
        expect(said.filter(line => line == "campAdvisorRefused")).toHaveLength(1)
    })

    test("no token goes without one to spend, in the last hour, or in Log only", async () => {
        lines()
        for (const [options, game] of [[{}, { resources: {} }], [{}, { resources: { [token]: 1 }, start: { RS: 1800 } }], [{ dryRun: true }, { resources: { [token]: 1 } }]]) {
            const { frames } = await run({ campAdvisorActivate: true, ...options }, { AAA: 0, areas: [camp(110, 105)], ...game })
            expect(frames.filter(([cmd]) => cmd == "aa")).toEqual([])
        }
    })
})
