import { EventEmitter } from "node:events"
import { createRequire } from "node:module"
import { afterEach, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

const ME = 7
const AreaType = { mainCastle: 1, nomadCamp: 27, samCamp: 29, khanCamp: 35, daimyoCastle: 37 }
const COOLING_DOWN = Number(Object.entries(require("../err.json")).find(([, name]) => name == "COOLING_DOWN")[0])
/** protocols.js says a march ended this long after it arrived. */
const MOVEMENT_DONE_AFTER_MS = 10_000

/** Random numbers that are the same in every run. */
function repeatable(seed = 1) {
    return () => (seed = seed * 16807 % 2147483647) / 2147483647
}

/**
 * The Nomad or Khan `plugin` in skip mode and the real attack queue against a game with one camp, whose every hit starts an hour's
 * wait and which refuses a `cra` during it. Runs for `runMs` with `commanders` on a march of `travelMs` each way,
 * and the game answers after `replyMs`. `slower` maps a commander to the ms its march out takes on top, and with
 * `namesCommander` false the marches home don't say whose they are.
 * Returns when each accepted `cra` left, the most marches on their way to the camp at once, and how many were refused.
 */
async function train({ plugin = "attackNomads", commanders, travelMs, runMs, delay, replyMs = 150, hiddenWaitAt, slower = {}, namesCommander = true, options = {} }) {
    vi.useFakeTimers()
    const startedAt = Date.now()
    for (const level of ["log", "info", "warn", "debug"])
        vi.spyOn(console, level).mockImplementation(() => {})
    const bot = fakeBot()
    bot.playerInfo.playerID = ME
    bot.botConfig.plugins.attack = { attackLimit: "", ...delay }
    bot.botConfig.plugins.attackNomads = { targetMode: 2, targetX: 110, targetY: 105, horse: 0, eventDifficulty: 12, ...options }
    bot.botConfig.plugins.attackKhan = { commanderWhiteList: "1-99", eventDifficulty: 12 }
    const khan = plugin == "attackKhan"
    const camp = { x: 110, y: 105, type: khan ? AreaType.khanCamp : AreaType.nomadCamp, extraData: khan ? [0, 0, 0, 0, 0, 0, 5] : [0, 0, 0, 0, 0, 5], timeSinceRequest: 0 }
    const movementEvents = new EventEmitter(), movements = []
    const sentAt = []
    let mostOnTheWay = 0, marching = 0, refusals = 0
    const castle = Object.assign(new EventEmitter(), {
        id: 1, kingdomID: 0, areaInfo: { type: 1, x: 100, y: 100 }, unlockedHorses: [],
        unitInventory: [{ unitInfo: { wodID: 10, fightType: 0, role: "melee", meleeAttack: 10 }, amount: 1e9 }],
    })
    const free = Array.from({ length: commanders }, (_, lordID) => ({ lordID, getEffects: () => ({}) }))
    const wanting = []
    const release = lordID => {
        free.push({ lordID, getEffects: () => ({}) })
        free.sort((a, b) => a.lordID - b.lordID)
        wanting.shift()?.(free.shift())
    }
    const reply = (cmd, obj, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, obj, result), replyMs)
    const areaEntry = () => [camp.type, camp.x, camp.y, ...camp.extraData]
    function land(march) {
        marching--
        camp.extraData = camp.extraData.with(2, 3600)
        setTimeout(() => {
            movements.splice(movements.indexOf(march), 1)
            movementEvents.emit("ended", march)
        }, MOVEMENT_DONE_AFTER_MS)
        movementEvents.emit("returning", { lord: { lordID: namesCommander ? march.lord.lordID : NaN }, owner: { ownerID: ME }, targetOwner: { ownerID: ME }, sourceAttack: camp })
        setTimeout(release, travelMs, march.lord.lordID)
    }
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        if (cmd == "dcl")
            return void reply(cmd, {})
        if (cmd == "adi")
            // The game answers with the camp as it is when the request reaches it, halfway to the reply.
            return void setTimeout(() => {
                const AI = areaEntry()
                setTimeout(() => bot.xtHandler.emit(cmd, { gaa: { AI } }, 0), replyMs / 2)
            }, replyMs / 2)
        if (cmd != "cra")
            return
        const leftAt = Date.now()
        // The game judges the attack when it reaches it, halfway to the reply.
        await new Promise(done => setTimeout(done, replyMs / 2))
        if (camp.extraData[2] > 0 || Date.now() - startedAt > hiddenWaitAt && !refusals) {
            refusals++
            return void reply(cmd, {}, COOLING_DOWN)
        }
        sentAt.push(leftAt)
        const outMs = travelMs + (slower[p.LID] ?? 0)
        const march = { lord: { lordID: p.LID }, owner: { ownerID: ME }, targetOwner: { ownerID: -1 }, kingdomID: 0, targetAttack: camp, arrivesAt: Date.now() + outMs }
        movements.push(march)
        mostOnTheWay = Math.max(mostOnTheWay, ++marching)
        setTimeout(land, outMs, march)
        reply(cmd, { AAM: { UM: { L: { ID: p.LID, VIS: p.LID } }, M: { KID: 0, TA: [0, camp.x, camp.y], TT: outMs / 1000, PT: 0 } } })
    }
    const protocols = {
        castles: [castle], movements, movementEvents, ClassTypes: {}, AreaType, KingdomID: { greatEmpire: 0 }, resources: { pegasusTicket: 0, coins: 0 },
        activeEvent: () => ({ EID: 72 }), lookTurn: task => task(),
        ClientCommands: {
            getAreaInfo: async () => ({ areaInfo: [camp] }),
            getNextMapObject: async () => ({ areaInfo: camp, result: 0 }),
            skipTarget: async () => {
                await new Promise(done => setTimeout(done, replyMs))
                camp.extraData = camp.extraData.with(2, 0)
                return { result: 0 }
            },
        },
    }
    const engine = loadModule("plugins/attack/attack.js", { bot, extra: { protocols } }).mod
    const commander = {
        waitForCommanderAvailable: () => free.length ? Promise.resolve(free.shift()) : new Promise(resolve => wanting.push(resolve)),
        freeCommander: release, commanderRefused: release, commanderStationed() {},
    }
    loadModule(`plugins/attack/${plugin}.js`, {
        bot, items: { eventAutoScalingCamps: [{ eventAutoScalingCampID: 5, camplevel: "50", playerRageCap: "1500", coolDown: "3600" }] },
        extra: { protocols, "protocols.js": protocols, "./attack.js": engine, "../commander.js": commander, "../skips.js": { spendSkip: () => "MS5" } },
    })
    bot.events.emit("eventStart", { EID: 72, EDID: 3, RS: 86400 })
    await vi.advanceTimersByTimeAsync(runMs)
    return { sentAt, mostOnTheWay, refusals }
}

/** For each attack that left after the first hit landed, the seconds since the one before it. */
const gapsOnceLanding = (sentAt, travelMs) =>
    sentAt.flatMap((at, i) => i > 0 && at > sentAt[0] + travelMs ? [(at - sentAt[i - 1]) / 1000] : [])
const EIGHT_SECONDS = { attackDelaySeconds: "8", attackDelayRandomizationSeconds: "0" }

test("a train on one camp keeps its attack delay once its hits land, and no attack goes into a landing's wait", async () => {
    const { sentAt, refusals, mostOnTheWay } = await train({ commanders: 25, travelMs: 80_500, runMs: 230_000, delay: EIGHT_SECONDS })
    const gaps = gapsOnceLanding(sentAt, 80_500)
    expect(refusals).toBe(0)
    expect(gaps.length).toBeGreaterThan(12)
    expect(Math.max(...gaps)).toBeLessThan(10)
    expect(mostOnTheWay).toBe(10)
})

test("a march reported over 10 s after it landed is no new landing", async () => {
    vi.spyOn(Math, "random").mockImplementation(repeatable())
    const { sentAt, refusals } = await train({ commanders: 25, travelMs: 80_500, runMs: 245_000, delay: { attackDelaySeconds: "6", attackDelayRandomizationSeconds: "4" } })
    const gaps = gapsOnceLanding(sentAt, 80_500)
    expect(refusals).toBe(0)
    expect(gaps.length).toBeGreaterThan(12)
    expect(Math.max(...gaps)).toBeLessThan(12.5)
})

test("a hit that lands while the attack screen loads holds the train up for seconds, not a minute", async () => {
    const { sentAt, refusals } = await train({ commanders: 25, travelMs: 85_800, runMs: 230_000, delay: EIGHT_SECONDS, replyMs: 600 })
    const gaps = gapsOnceLanding(sentAt, 85_800)
    expect(refusals).toBe(0)
    expect(gaps.length).toBeGreaterThan(5)
    expect(Math.max(...gaps)).toBeLessThan(20)
})

test("Khan attacks wait for their own landings instead of going into the wait they start", async () => {
    const { sentAt, refusals } = await train({ plugin: "attackKhan", commanders: 25, travelMs: 96_000, runMs: 300_000, delay: EIGHT_SECONDS })
    const gaps = gapsOnceLanding(sentAt, 96_000)
    expect(refusals).toBe(0)
    expect(gaps.length).toBeGreaterThan(12)
    expect(Math.max(...gaps)).toBeLessThan(15)
})

test.each([true, false])("two hits that land almost together are two landings, and no attack goes between them (home names its commander: %s)", async namesCommander => {
    // Every third commander is slower by about one attack delay, so its hit lands just before or after the next one's.
    const refused = {}
    for (const extra of [7_600, 7_700, 7_800, 7_900, 8_000, 8_100, 8_200, 8_300]) {
        const slower = Object.fromEntries([2, 5, 8, 11, 14, 17, 20, 23].map(lordID => [lordID, extra]))
        const { sentAt, refusals } = await train({ commanders: 25, travelMs: 80_500, runMs: 230_000, delay: EIGHT_SECONDS, slower, namesCommander })
        refused[extra] = refusals
        expect(sentAt.length).toBeGreaterThan(20)
        vi.useRealTimers()
    }
    expect(Object.values(refused)).toEqual(Array(8).fill(0))
})

test("a camp attack refused as COOLING_DOWN logs what the wait for own landings saw", async () => {
    const travelMs = 80_500
    await train({ commanders: 25, travelMs, runMs: 130_000, delay: EIGHT_SECONDS, hiddenWaitAt: 100_000 })
    const seen = console.warn.mock.calls.filter(([key]) => key == "attackRejectedDetails").map(([, details]) => JSON.parse(details))
    expect(seen).toHaveLength(1)
    const [{ error, x, y, cleared, home, marches }] = seen
    expect({ error, x, y }).toEqual({ error: "COOLING_DOWN", x: 110, y: 105 })
    expect(cleared).toMatchObject({ wait: 0 })
    expect(cleared.at).toBeLessThanOrEqual(0)
    expect(home.at).toBeLessThan(0)
    expect(home.wait).toBe(3600)
    expect(marches.length).toBeGreaterThan(5)
    expect(marches.every(at => Math.abs(at) <= travelMs + 10_000)).toBe(true)
})

test("faster attacks leave a Nomad camp 2 seconds sooner, up to the limit every attack shares", async () => {
    const pace = async campFaster => {
        const { sentAt, refusals } = await train({ commanders: 60, travelMs: 80_500, runMs: 230_000, delay: EIGHT_SECONDS, options: { campFaster } })
        const gaps = gapsOnceLanding(sentAt, 80_500)
        expect(refusals).toBe(0)
        expect(sentAt.filter(at => at < sentAt[0] + 180_000).length).toBeLessThanOrEqual(27)
        return { mean: gaps.reduce((a, b) => a + b, 0) / gaps.length, least: Math.min(...gaps) }
    }
    const plain = await pace(false), faster = await pace(true)
    expect(plain.least).toBeGreaterThanOrEqual(8)
    expect(faster.least).toBeGreaterThanOrEqual(6)
    expect(plain.mean - faster.mean).toBeGreaterThan(1)
})
