import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { melee, ranged, tool, unit } = require("./harness/army-bots.cjs")
const { runEvent } = require("./harness/event-bots.cjs")
const { loadModule } = require("./harness/load.cjs")
const daimyoTrace = require("./fixtures/protocol/daimyo-20261120.json")

afterEach(() => vi.restoreAllMocks())

const LADDER = 614, RAM = 611, MANTLET = 615, ARCHER = 603
const empty = [-1, 0]
const REPORT = [[[900, 40]], [[900, 80]], [[900, 40]], []]
const siegeTools = () => [
    tool(LADDER, 400, { wallBonus: "10", slotTypes: "1,2" }), tool(RAM, 400, { gateBonus: "10", slotTypes: "1" }), tool(MANTLET, 400, { defRangeBonus: "10", slotTypes: "1,2" }),
]
/** Every attack in the queue gets its turn at once, and the spies' trip takes no time. */
const waitToAttack = job => job({ outsideQueue: async () => {} })

/** The game's answers to the spies and to the attack screen, whose map entry is `ai(x, y)`. The screen shows a report once spies went, or from the start when one is `standing`. */
const spyGame = (ai, { spies = 12, standing = false } = {}) => {
    let spied = standing
    return (cmd, p) => {
        spied ||= cmd == "csm"
        return answers(ai, spies, spied, p)[cmd]
    }
}
const answers = (ai, spies, spied, p) => ({
    ssi: [{ TX: p.TX, TY: p.TY, AS: spies }, 0],
    csm: [{ A: { M: { TT: 1, PT: 0, TA: [ai(p.TX, p.TY)[0], p.TX, p.TY] } } }, 0],
    adi: [{ gaa: { AI: ai(p.TX, p.TY) }, S: spied ? REPORT : [[], [], [], []], B: { AIE: [] } }, 0],
})
const commands = frames => frames.map(([cmd]) => cmd).filter(cmd => ["ssi", "csm", "adi"].includes(cmd))

describe("Attack Khan with wave 1 from a spy report", () => {
    /** A Khan camp's map entry: its scaling camp 5 at AI 9 and its wall of 40 at AI 10. */
    const campAI = (x, y) => [35, x, y, 0, 0, 0, 0, 0, 0, 5, 40, 0, 0]
    const inventory = () => [melee(601, 5000, { meleeAttack: "90" }), ranged(ARCHER, 5000, { rangeAttack: "80" }), unit(162, 500, { typ: "Attack", slotTypes: "1,2,9", khanTabletBooster: "4" }), ...siegeTools()]
    const khan = (game = {}, options = {}) => runEvent("attackKhan", { commanderWhiteList: "1-99", spyWaveOne: true, ...options }, {
        inventory: inventory(), areas: [{ type: 35, x: 110, y: 105, extraData: campAI(110, 105).slice(3) }], start: { EDID: 3 },
        items: { eventAutoScalingCamps: [{ eventAutoScalingCampID: 5, camplevel: "50", playerRageCap: "1500" }] },
        waitToAttack, answer: spyGame(campAI), ...game,
    })

    test("spies the camp, reads the report, and fills wave 1 from it", async () => {
        const { cra, frames } = await khan()
        expect(commands(frames)).toEqual(["adi", "ssi", "csm", "adi"])
        // Level 50: the camp's wall of 40 takes 4 ladders a side, and the ranged defence of 100 takes 10 mantlets.
        expect(cra.A[0].L).toEqual({ T: [[LADDER, 4], [MANTLET, 10]], U: [[ARCHER, 52], empty] })
        expect(cra.A[0].M).toEqual({ T: [[LADDER, 4], [MANTLET, 10], empty], U: [[ARCHER, 154], ...Array(5).fill(empty)] })
    })

    test("spies once for several attacks, since the report stays on the camp", async () => {
        const { sent, frames } = await khan({ sends: 3 })
        expect(sent).toHaveLength(3)
        expect(commands(frames)).toEqual(["adi", "ssi", "csm", "adi", "adi", "adi"])
    })

    test("a report from before the bot started is used without spying", async () => {
        const { sent, frames } = await khan({ answer: spyGame(campAI, { standing: true }) })
        expect(sent).toHaveLength(1)
        expect(commands(frames)).toEqual(["adi"])
    })

    describe("which wall tools wave 1 takes", () => {
        /** The items file's Khan ladders, all 25 wall and told apart by their tablets, and a level 10 workshop ladder. */
        const WEAK = 740, BEST = 561, WORKSHOP = 276
        const ladder = (wodID, amount, info) => tool(wodID, amount, { wallBonus: "25", slotTypes: "1,2,9", ...info })
        const stock = (...ids) => [ranged(ARCHER, 5000, { rangeAttack: "80" }), ...siegeTools(), ...[
            ladder(WEAK, 400, { khanTabletBooster: "3", name: "Eventtool" }), ladder(BEST, 400, { khanTabletBooster: "7", name: "Eventtool" }),
            ladder(WORKSHOP, 400, { wallBonus: "30", amountPerWave: "25", name: "Workshop" }),
        ].filter(unit => ids.includes(unit.unitInfo.wodID))]
        const written = { kind: "custom", left: { tools: [null, null], units: [{ item: ARCHER, amount: 40 }, null] }, front: { tools: [null, null, null], units: Array(6).fill(null) }, right: { tools: [null, null], units: [null, null] } }
        const wallTool = async (options, ...ids) => (await khan({ inventory: stock(...ids) }, options)).cra.A[0].L.T[0][0]

        test.each([
            ["the event tools with the most tablets first", {}, BEST],
            ["Use the weakest event tools first", { lowValueChests: true }, WEAK],
            ["Wall tools before event tools", { eventWallToolsFirst: true }, LADDER],
            ["Waves ignores the switches it hides", { armyMode: "waves", lowValueChests: true, eventWallToolsFirst: true, waves: { kind: "manual", waves: [written], ast: [null, null, null], rw: Array(8).fill(null) } }, BEST],
        ])("%s", async (_, options, wodID) => {
            expect(await wallTool(options, WEAK, BEST, WORKSHOP)).toBe(wodID)
        })

        test("limited workshop tools are spent only when nothing else breaks the wall", async () => {
            const units = stock(WORKSHOP)
            expect((await khan({ inventory: units })).cra.A[0].L.T[0][0]).toBe(LADDER)
            const { cra } = await khan({ inventory: units.filter(unit => unit.unitInfo.wodID != LADDER) })
            expect(cra.A[0].L.T[0]).toEqual([WORKSHOP, 2])
        })
    })

    test("with no spies it sends nothing and waits 10 minutes", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const { sent, statuses } = await khan({ answer: spyGame(campAI, { spies: 0 }) })
        expect(sent).toEqual([])
        expect(statuses.at(-1)).toMatchObject({ state: "waiting", reasonKey: "statusSpyNoReport", params: { minutes: 10 } })
    })
})

describe("Attack Daimyo with wave 1 from a spy report", () => {
    const { GAAAreaInfo } = loadModule("protocols.js").mod.ClassTypes
    const traced = daimyoTrace.gaa_reply.reply.payload.AI
    /** The castles' map entries as the capture has them: wall 110, gate 110 and moat 0 at AI 9 to 11. */
    const castleAI = (x, y) => traced.find(ai => ai[1] == x && ai[2] == y)
    const daimyoCastles = [{ id: "1", rank: "1", level: "81", coolDown: "1800" }, { id: "11", rank: "2", level: "91", coolDown: "3600" }]
    const daimyo = (inventory, game = {}) => runEvent("attackDaimyo", { commanderWhiteList: "1-99", targetMode: 1, spyWaveOne: true }, {
        inventory, start: { EDID: -1 }, items: { daimyoCastles, eventAutoScalingCamps: [] }, areas: traced.map(ai => new GAAAreaInfo(ai)),
        castle: { areaInfo: { type: 1, x: 690, y: 520 } }, waitToAttack, answer: spyGame(castleAI), ...game,
    })

    test("breaks the castle's wall and gate in wave 1, as the report and its map entry call for", async () => {
        const { cra, frames } = await daimyo([melee(601, 900, { meleeAttack: "90" }), ranged(ARCHER, 900, { rangeAttack: "80" }), ...siegeTools()])
        expect(commands(frames)).toEqual(["ssi", "csm", "adi"])
        expect([cra.TX, cra.TY]).toEqual([695, 528])
        // Level 81: 64 troops a flank and 192 on the front; wall 110 and gate 110 take 11 tools each.
        expect(cra.A[0].L).toEqual({ T: [[LADDER, 11], [MANTLET, 10]], U: [[ARCHER, 64], empty] })
        expect(cra.A[0].M).toEqual({ T: [[LADDER, 11], [RAM, 11], [MANTLET, 10]], U: [[ARCHER, 192], ...Array(5).fill(empty)] })
    })

    test("with no tools for the gate it stops, saying why", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {})
        const { sent, statuses } = await daimyo([ranged(ARCHER, 900, { rangeAttack: "80" }), ...siegeTools().filter(t => t.unitInfo.wodID != RAM)])
        expect(sent).toEqual([])
        expect(statuses.at(-1)).toMatchObject({ state: "error", reasonKey: "statusSpyToolsShort" })
    })
})
