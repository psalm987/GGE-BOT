import { createRequire } from "node:module"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { KHAN_TAUNT_HOLDS, READ_BACK_MAX_CASTLES, READ_BACK_MAX_DEFENCE_SLOTS, READ_BACK_MAX_DEFENCE_TOOLS, READ_BACK_MAX_MOVEMENTS, READ_BACK_MAX_SEEN, READ_BACK_MAX_UNIT_KINDS, ReadBack } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const ActionType = require("../actions.json")
const { MAX_CASTLES, MAX_MOVEMENTS, MAX_DEFENCE_SLOTS, MAX_DEFENCE_TOOLS, MAX_UNIT_KINDS } = require("../readBack.js")
const { MAX_SEEN } = require("../seenPlaces.js")
const { TAUNT_HOLDS } = require("../khan.js")
const castleLists = require("./fixtures/protocol/read-back-castles.json")
const khan = require("./fixtures/protocol/khan-20261122.json")

const NOW = 1_800_000_000_000
const ME = 2000001
const units = [
    { wodID: 271, role: "melee" }, { wodID: 272, role: "ranged" }, { wodID: 950, toolCategory: "Basic", typ: "Attack" }, { wodID: 10, role: "ranged" },
    { wodID: 220, role: "melee", fightType: "1" }, { wodID: 222, role: "melee", fightType: "1" },
    { wodID: 110, typ: "Defence" }, { wodID: 112, typ: "Defence" }, { wodID: 622, typ: "Defence" },
    { wodID: 106, typ: "Attack", ragePointBonus: "1" }, { wodID: 563, typ: "Attack", ragePointBonus: "2" },
]
const owners = [{ OID: ME, N: "Ada", AID: 9 }, { OID: 3, N: "Friend", AID: 9 }, { OID: 6, N: "Raider", AID: 4 }]

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

/** A `gam` entry: by default the account's own attack on a baron tower, 600 s long with 100 s behind it. */
const march = ({ id, type = 0, from = ME, to = -1, target = [2, 5, 6, 77, -1], source = [1, 693, 526, 1000001, ME, 8, 8, 7, 7, 2, "Main Keep"], army = {}, ...m }) =>
    ({ M: { MID: id, T: type, KID: 0, OID: from, SID: from, TID: to, TT: 600, PT: 100, HBW: -1, TA: target, SA: source, ...m }, ...army })
const myKeep = [1, 693, 526, 1000001, ME, 8, 8, 7, 7, 2, "Main Keep"]

/** The game's side of a signed-in bot. `report` has the game list its coins, which is when the worker reports its status. */
function session(items = {}) {
    const bot = fakeBot()
    bot.playerInfo.playerID = ME
    const reports = []
    const parentPort = { on() {}, postMessage: ([type, payload]) => type == ActionType.StatusUser && reports.push(structuredClone(payload.readBack)) }
    loadModule("protocols.js", { bot, items: { units, ...items }, parentPort })
    const emit = (command, payload) => bot.xtHandler.emit(command, payload, 0)
    const report = (coins = 1000, rubies = 50) => {
        emit("gcu", { C1: coins, C2: rubies })
        return reports.at(-1)
    }
    return { emit, report, reports, bot }
}

describe("the read-back snapshot in the worker's status report", () => {
    test("lists each castle's stores with what an hour adds or takes", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleLists.dcl)

        vi.setSystemTime(NOW + 90_000)
        const { castles } = report()

        expect(castles.map(castle => [castle.kingdom, castle.id])).toEqual([[0, 1000001], [0, 1000002], [4, 1000003]])
        expect(castles[0].readAt, "when the game listed the stores, not when the report left").toBe(NOW)
        expect(castles[0].stock.wood).toEqual({ amount: 175000, max: 175000, perHour: 19 })
        expect(castles[0].stock.stone).toEqual({ amount: 139641, max: 175000, perHour: 1623 })
        expect(castles[0].stock.food, "food is what the castle makes less what its troops eat").toEqual({ amount: 763000, max: 763000, perHour: 22611 })
        expect(castles[2].stock.mead, "a castle that only drinks its mead").toEqual({ amount: 7400000, max: 9000000, perHour: -53972 })
    })

    test("leaves out a good the castle neither holds nor makes", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleLists.dcl)

        expect(Object.keys(report().castles[2].stock)).toEqual(["food", "mead", "aqua"])
    })

    test("has no stores for a castle the game hasn't listed stores for", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)

        expect(report().castles).toEqual([])
    })

    test("reads a captured Khan taunt as an attack coming in, with its soldiers and when it lands", () => {
        const { emit, report } = session()
        emit("gam", khan.gam[1].payload)

        const { movements, movementCount } = report()

        expect(movementCount).toBe(1)
        expect(movements).toEqual([{
            id: 436025526, side: "incoming", kind: "attack", byGame: true, kingdom: 0,
            from: { type: 35, x: 114, y: 320, name: null },
            to: { type: 1, x: 293, y: 226, name: "<redacted>" },
            sender: null,
            // The 271s and 272s of the three flanks; the 950s are tools.
            troops: 35 + 77 + 70 + 56 + 63 + 70,
            totalSeconds: 400,
            arrivesAt: NOW + 397_000,
            stationedUntil: null,
        }])
    })

    test("tells the account's own marches, friendly troops coming to it and other players' marches apart", () => {
        const { emit, report } = session()
        emit("gam", { O: owners, M: [
            march({ id: 1 }),
            march({ id: 2, to: ME, SID: -1, target: myKeep, source: [2, 5, 6, 77, -1] }),
            march({ id: 3, type: 1, from: 3, to: ME, target: myKeep, source: [1, 1, 1, 30, 3, 0, 0, 0, 0, 0, "Friend Hall"], army: { A: [[10, 250]] } }),
            march({ id: 4, from: 6, to: 3 }),
        ] })

        const byId = Object.fromEntries(report().movements.map(m => [m.id, m]))

        expect(byId[1]).toMatchObject({ side: "own", kind: "attack", sender: null, troops: null })
        expect(byId[2]).toMatchObject({ side: "own", kind: "return", to: { name: "Main Keep" } })
        expect(byId[3]).toMatchObject({ side: "support", kind: "station", sender: "Friend", troops: 250, from: { name: "Friend Hall" } })
        expect(byId[4]).toMatchObject({ side: "other", kind: "attack", sender: "Raider" })
    })

    test("leaves out an army that already stands in its castle", () => {
        const { emit, report } = session()
        emit("gam", { O: owners, M: [march({ id: 1, type: 1, PT: 600, TT: 600 }), march({ id: 2 })] })

        expect(report().movements.map(m => m.id)).toEqual([2])
    })

    test("reads every kind of attack the game client counts as one, and a march that only supports as support", () => {
        const { emit, report } = session()
        const attackTypes = [0, 11, 17, 18, 19, 20, 21, 23, 24, 25, 27, 28, 29, 30, 31, 33, 34]
        emit("gam", { O: owners, M: [
            ...attackTypes.map(type => march({ id: 100 + type, type, from: 6, to: ME, target: myKeep })),
            ...[26, 32].map(type => march({ id: 100 + type, type, from: 3, to: ME, target: myKeep })),
        ] })

        const byType = Object.fromEntries(report().movements.map(m => [m.id - 100, [m.side, m.kind]]))

        expect(Object.keys(byType)).toHaveLength(attackTypes.length + 2)
        for (const type of attackTypes)
            expect(byType[type], `type ${type}`).toEqual(["incoming", "attack"])
        expect(byType[26]).toEqual(["support", "other"])
        expect(byType[32]).toEqual(["support", "other"])
    })

    test("never calls a march at the account friendly unless it is known to help", () => {
        const { emit, report } = session()
        emit("gam", { O: owners, M: [3, 99].map(type => march({ id: 100 + type, type, from: 6, to: ME, target: myKeep })) })

        expect(Object.fromEntries(report().movements.map(m => [m.id - 100, [m.side, m.kind]]))).toEqual({ 3: ["other", "spy"], 99: ["other", "other"] })
    })

    test("tells an attack on an ally from an ally's own attack", () => {
        const { emit, report, bot } = session()
        bot.playerInfo.alliance = { id: 9 }
        emit("gam", { O: owners, M: [march({ id: 1, from: 6, to: 3 }), march({ id: 2, from: 3, to: 6 })] })

        expect(Object.fromEntries(report().movements.map(m => [m.id, m.side]))).toEqual({ 1: "allyAttacked", 2: "other" })
    })

    test("names the targets and neighbours near the account's castles, from map replies the bot got anyway", () => {
        const { emit, report, bot } = session()
        emit("gcl", castleLists.gcl)
        emit("gaa", { KID: 0, AI: [[2, 700, 530, 77, -1], [1, 690, 520, 55, 6], myKeep, [0, 701, 531], [2, 900, 900, 78, -1]] })

        expect(report().seen).toEqual([{ kingdom: 0, type: 1, x: 690, y: 520 }, { kingdom: 0, type: 2, x: 700, y: 530 }])
        expect(bot.sent).toEqual([])

        emit("gaa", { KID: 0, AI: [[0, 700, 530]] })
        expect(report().seen, "a tile that now stands empty").toEqual([{ kingdom: 0, type: 1, x: 690, y: 520 }])
        vi.setSystemTime(NOW + 13 * 60 * 60_000)
        expect(report().seen, "nothing has shown it for 13 hours").toEqual([])
    })

    test("tells market carts and troops moved between the account's castles from marches home", () => {
        const { emit, report } = session()
        const goods = { G: [["W", 500], ["F", 0]] }
        const north = [1, 658, 562, 1000002, ME, 8, 8, 7, 7, 2, "North Post"]
        emit("gam", { O: owners, M: [
            march({ id: 1, type: 5, to: ME, target: north, army: goods }),
            march({ id: 2, type: 5, to: 3, target: [1, 1, 1, 30, 3, 0, 0, 0, 0, 0, "Friend Hall"], army: goods }),
            march({ id: 3, type: 6, to: ME, target: north, army: { A: [[10, 40]] } }),
            march({ id: 4, type: 2, to: ME, SID: -1, target: myKeep, source: [2, 5, 6, 77, -1], army: goods }),
        ] })

        const byId = Object.fromEntries(report().movements.map(m => [m.id, [m.side, m.kind]]))

        expect(byId).toEqual({ 1: ["own", "market"], 2: ["own", "market"], 3: ["own", "transfer"], 4: ["own", "return"] })
    })

    test("keeps a stationed army on the list until its stay ends, and says when that is", () => {
        const { emit, report } = session()
        emit("gam", { O: owners, M: [march({ id: 1, type: 1, from: 3, to: ME, target: myKeep, PT: 600, TT: 600, army: { A: [[10, 250]], UM: { TWD: 3600, PWD: 600, L: {} } } })] })

        expect(report().movements).toMatchObject([{ id: 1, kind: "station", arrivesAt: NOW, stationedUntil: NOW + 3_000_000 }])
        vi.setSystemTime(NOW + 3_000_000)
        expect(report().movements).toEqual([])
    })

    test("keeps the marches at the account first when there are more than it carries, and says how many there were", () => {
        const { emit, report } = session()
        const others = Array.from({ length: MAX_MOVEMENTS + 20 }, (_, i) => march({ id: 100 + i, from: 6, to: 3, PT: 500 - i }))
        emit("gam", { O: owners, M: [...others, march({ id: 1, PT: 0 }), march({ id: 2, from: 6, to: ME, target: myKeep, PT: 0 })] })

        const snapshot = report()

        expect(snapshot.movementCount).toBe(MAX_MOVEMENTS + 22)
        expect(snapshot.movements).toHaveLength(MAX_MOVEMENTS)
        expect(snapshot.movements.slice(0, 2).map(m => [m.id, m.side])).toEqual([[2, "incoming"], [1, "own"]])
        expect(snapshot.movements[2].arrivesAt, "the rest by who lands first").toBeLessThan(snapshot.movements[3].arrivesAt)
    })

    test("leaves the session's gains to the runner, which counts them across reconnects", () => {
        const { report } = session()
        expect(report(1000, 50)).not.toHaveProperty("session")
    })

    test("is a snapshot the app accepts, and small enough to ride in every status report", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleLists.dcl)
        emit("gam", { O: owners, M: Array.from({ length: 100 }, (_, i) => march({ id: i + 1, from: 6, to: ME, target: myKeep, source: [1, 1, 1, 30, 6, 0, 0, 0, 0, 0, "A castle with a long name"], army: { GA: { L: [[271, 4200]] } } })) })

        const snapshot = report()

        expect(ReadBack.safeParse(snapshot).error).toBeUndefined()
        expect(JSON.stringify(snapshot).length).toBeLessThan(26_000)
    })

    test("caps its lists where the app's schema does", () => {
        expect([MAX_CASTLES, MAX_MOVEMENTS, MAX_DEFENCE_SLOTS, MAX_DEFENCE_TOOLS, MAX_SEEN, MAX_UNIT_KINDS])
            .toEqual([READ_BACK_MAX_CASTLES, READ_BACK_MAX_MOVEMENTS, READ_BACK_MAX_DEFENCE_SLOTS, READ_BACK_MAX_DEFENCE_TOOLS, READ_BACK_MAX_SEEN, READ_BACK_MAX_UNIT_KINDS])
    })
})

const dfc = khan.dfc_1.reply.payload
/** The castle lists, with soldiers in the main castle: 8,375 defenders and 100 attackers. */
function castlesWithTroops() {
    const dcl = structuredClone(castleLists.dcl)
    dcl.C[0].AI[0].AC = [[220, 959], [222, 7416], [271, 100], [110, 5]]
    return dcl
}

describe("the main castle's defence in the snapshot", () => {
    test("is absent until the game has listed the defence", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)

        expect(report()).not.toHaveProperty("defence")
    })

    test("reads a captured defence: the works, each side's slots, the room and the tools in storage", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castlesWithTroops())
        emit("dfc", dfc)

        vi.setSystemTime(NOW + 90_000)
        const { defence } = report()

        const balistraria = amount => ({ wodID: 110, amount })
        expect(defence).toEqual({
            kingdom: 0, id: 1000001, readAt: NOW,
            wall: {
                level: 8, defence: 315.7, troops: 5031, room: 5031, extraFlankSlot: false,
                sides: {
                    left: { share: 30, slots: Array(4).fill(balistraria(686)) },
                    front: { share: 40, slots: [balistraria(699), { wodID: 622, amount: 303 }, balistraria(699), balistraria(699), { wodID: 622, amount: 303 }, balistraria(699)] },
                    right: { share: 30, slots: Array(4).fill(balistraria(686)) },
                },
            },
            // The capture has no gate figure.
            gate: { level: 7, defence: null },
            moat: { level: 2, defence: 147, sides: { left: [{ wodID: 112, amount: 686 }], front: [{ wodID: 112, amount: 699 }], right: [{ wodID: 112, amount: 686 }] } },
            courtyard: { troops: 433000, room: 433000, allianceRoom: 252500, slots: [null, null, null] },
            // The capture's storage holds tools only.
            defenders: 0,
            defenderUnits: [],
            tools: [{ wodID: 110, amount: 50497 }, { wodID: 112, amount: 41263 }, { wodID: 622, amount: 5309 }],
        })
    })

    test("shows an empty slot as empty, the gate figure when the game sends one, and only defence tools from storage", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dfc", { ...dfc, GD: 306.6, dfw: { ...dfc.dfw, L: { S: [[110, 12], [-1, 0]], UP: 30, UC: 0 } }, gui: { I: [[271, 4000], [950, 800], [110, 0], [622, 9]] } })

        const { defence } = report()

        expect(defence.wall.sides.left.slots).toEqual([{ wodID: 110, amount: 12 }, null])
        expect(defence.gate).toEqual({ level: 7, defence: 306.6 })
        expect(defence.tools).toEqual([{ wodID: 622, amount: 9 }])
    })

    test("ignores a defence the game refused and one of another castle", () => {
        const { emit, report, bot } = session()
        emit("gcl", castleLists.gcl)
        bot.xtHandler.emit("dfc", dfc, 28)
        emit("dfc", { ...dfc, A: [4, 658, 562, 1000002, ME, 8, 8, 7, 7, 2, "North Post"] })

        expect(report()).not.toHaveProperty("defence")
    })

    test("keeps within its caps and stays a snapshot the app accepts", () => {
        const tools = Array.from({ length: 60 }, (_, i) => ({ wodID: 3000 + i, typ: "Defence" }))
        const { emit, report } = session({ units: [...units, ...tools] })
        emit("gcl", castleLists.gcl)
        const many = Array.from({ length: 30 }, () => [110, 999])
        emit("dfc", { ...dfc, dfw: { ...dfc.dfw, M: { S: many, UP: 40, UC: 0 } }, gui: { I: tools.map(({ wodID }, i) => [wodID, 1000 + i]) } })

        const snapshot = report()

        expect(snapshot.defence.wall.sides.front.slots).toHaveLength(MAX_DEFENCE_SLOTS)
        expect(snapshot.defence.tools).toHaveLength(MAX_DEFENCE_TOOLS)
        expect(snapshot.defence.tools[0].amount, "the largest stocks first").toBe(1059)
        expect(ReadBack.safeParse(snapshot).error).toBeUndefined()
        expect(JSON.stringify(snapshot.defence).length).toBeLessThan(2_000)
    })
})

describe("reading the main castle's defence for the snapshot", () => {
    const dfcSent = bot => bot.sent.filter(([command]) => command == "dfc")
    function signedIn() {
        const game = session()
        game.emit("gcl", castleLists.gcl)
        game.bot.events.emit("load")
        return game
    }

    test("asks the game a few minutes after sign-in, the way the defence screen does", async () => {
        const { bot } = signedIn()

        await vi.advanceTimersByTimeAsync(119_000)
        expect(dfcSent(bot)).toEqual([])
        await vi.advanceTimersByTimeAsync(4 * 60_000 + 1000)
        expect(dfcSent(bot)).toEqual([["dfc", { CX: 693, CY: 526, AID: 1000001, KID: -1 }]])
    })

    test("asks again no sooner than 15 minutes after the last answer, and within 25", async () => {
        const { bot, emit } = signedIn()
        await vi.advanceTimersByTimeAsync(6 * 60_000)
        emit("dfc", dfc)

        await vi.advanceTimersByTimeAsync(15 * 60_000 - 1000)
        expect(dfcSent(bot)).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(10 * 60_000 + 2000)
        expect(dfcSent(bot)).toHaveLength(2)
    })

    test("doesn't ask while a defence another part of the bot read is fresh", async () => {
        const { bot, emit } = signedIn()
        await vi.advanceTimersByTimeAsync(60_000)
        emit("dfc", dfc)

        await vi.advanceTimersByTimeAsync(15 * 60_000)
        expect(dfcSent(bot), "the Khan gate's read stands in for the first one").toEqual([])
        await vi.advanceTimersByTimeAsync(11 * 60_000)
        expect(dfcSent(bot)).toHaveLength(1)
    })

    test("stops asking once the worker unloads", async () => {
        const { bot } = signedIn()
        bot.events.emit("unload")

        await vi.advanceTimersByTimeAsync(60 * 60_000)
        expect(dfcSent(bot)).toEqual([])
    })
})

describe("the Khan rage bar in the snapshot", () => {
    const state = { rage: 1426, needed: 2460, campLevel: 50, lastGain: 1426, lastGainAt: NOW - 5000, eventRunning: true, hold: "toolsShort" }

    test("is absent while no Khan plugin shares one", () => {
        const { report } = session()

        expect(report()).not.toHaveProperty("khanRage")
    })

    test("carries what the Khan plugin shares, as it stands when the report leaves", () => {
        const { report } = session()
        const shared = { ...state }
        require("../khanRage.js").shareKhanRage(() => shared)

        expect(report().khanRage, "with no camp figures or storage read to add").toEqual({ ...state, baseRage: null, critChance: null, rageTools: null })
        shared.rage = 2460
        const snapshot = report()
        expect(snapshot.khanRage.rage).toBe(2460)
        expect(ReadBack.safeParse(snapshot).error).toBeUndefined()
    })

    test("is absent again while the plugin has nothing to show, and reads a bar of unknown size as such", () => {
        const { report } = session()
        const { shareKhanRage } = require("../khanRage.js")

        shareKhanRage(() => undefined)
        expect(report()).not.toHaveProperty("khanRage")
        shareKhanRage(() => ({ rage: 300, needed: NaN, campLevel: null, lastGain: null, lastGainAt: null, eventRunning: true, hold: undefined }))
        expect(report().khanRage).toEqual({ rage: 300, needed: null, campLevel: null, lastGain: null, lastGainAt: null, eventRunning: true, hold: null, baseRage: null, critChance: null, rageTools: null })
    })

    test("names the same taunt holds as the app's schema", () => {
        expect(TAUNT_HOLDS.map(([hold]) => hold)).toEqual([...KHAN_TAUNT_HOLDS])
    })
})


describe("when the worker reports the snapshot again", () => {
    test("a second after marches set out, once for a bunch, with no coin report", async () => {
        const { emit, reports } = session()
        emit("gam", { O: owners, M: [march({ id: 1 })] })
        emit("gam", { O: owners, M: [march({ id: 2 })] })

        await vi.advanceTimersByTimeAsync(999)
        expect(reports).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(reports.map(r => r.movements.map(m => m.id))).toEqual([[1, 2]])
    })

    test("a second after a march is over, without it", async () => {
        const { emit, reports } = session()
        emit("gam", { O: owners, M: [march({ id: 1, TT: 60, PT: 0 })] })
        await vi.advanceTimersByTimeAsync(1000)

        await vi.advanceTimersByTimeAsync(70_000 + 1000)
        expect(reports.at(-1).movements).toEqual([])
        expect(reports.at(-1).at, "the report that leaves it out follows the end by a second").toBe(NOW + 71_000)
    })

    test("a second after the game lists the castles or the main castle's defence", async () => {
        const { emit, reports } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleLists.dcl)
        await vi.advanceTimersByTimeAsync(1000)
        expect(reports.at(-1).castles).toHaveLength(3)

        emit("dfc", dfc)
        await vi.advanceTimersByTimeAsync(1000)
        expect(reports).toHaveLength(2)
        expect(reports.at(-1).defence.id).toBe(1000001)
    })
})

describe("reading the castle list for the snapshot", () => {
    const dclSent = bot => bot.sent.filter(([command]) => command == "dcl")
    function signedIn() {
        const game = session()
        game.emit("gcl", castleLists.gcl)
        game.bot.events.emit("load")
        return game
    }

    test("asks the game one to two minutes after sign-in, the way the castle overview does", async () => {
        const { bot } = signedIn()

        await vi.advanceTimersByTimeAsync(59_000)
        expect(dclSent(bot)).toEqual([])
        await vi.advanceTimersByTimeAsync(62_000)
        expect(dclSent(bot)).toEqual([["dcl", { CD: 1 }]])
    })

    test("asks again no sooner than five minutes after the last list, and within ten", async () => {
        const { bot, emit } = signedIn()
        await vi.advanceTimersByTimeAsync(121_000)
        emit("dcl", castleLists.dcl)

        await vi.advanceTimersByTimeAsync(5 * 60_000 - 1000)
        expect(dclSent(bot)).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(5 * 60_000 + 2000)
        expect(dclSent(bot)).toHaveLength(2)
    })

    test("doesn't ask while a list another part of the bot asked for is fresh", async () => {
        const { bot, emit } = signedIn()
        await vi.advanceTimersByTimeAsync(50_000)
        emit("dcl", castleLists.dcl)

        await vi.advanceTimersByTimeAsync(5 * 60_000)
        expect(dclSent(bot)).toEqual([])
        await vi.advanceTimersByTimeAsync(5 * 60_000 + 1000)
        expect(dclSent(bot)).toHaveLength(1)
    })

    test("stops asking once the worker unloads", async () => {
        const { bot } = signedIn()
        bot.events.emit("unload")

        await vi.advanceTimersByTimeAsync(60 * 60_000)
        expect(dclSent(bot)).toEqual([])
    })
})

describe("each castle's troops, tools and order in the snapshot", () => {
    /** The castle list with the main castle's units, keep troops and order figures. */
    function castleList(gpa) {
        const dcl = structuredClone(castleLists.dcl)
        const main = dcl.C[0].AI[0]
        main.AC = [[271, 100], [220, 959], [222, 7416], [110, 5], [950, 30], [106, 4], [272, 0]]
        main.SHI = [[271, 20]]
        Object.assign(main.gpa, gpa)
        return dcl
    }

    test("groups the units by what they do, the largest stocks first, counting the keep's troops too", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleList({}))

        const [main, north] = report().castles

        expect(main.units).toEqual({
            defenders: [{ wodID: 222, amount: 7416 }, { wodID: 220, amount: 959 }],
            attackers: [{ wodID: 271, amount: 120 }],
            defenceTools: [{ wodID: 110, amount: 5 }],
            attackTools: [{ wodID: 950, amount: 30 }, { wodID: 106, amount: 4 }],
        })
        expect(north.units).toEqual({ defenders: [], attackers: [], defenceTools: [], attackTools: [] })
    })

    test("reads public order, the productivity it gives, guards and population as the game's overview shows them", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleList({ NDP: 2700, R: 150, S: 50, GRD: 640, P: 1210 }))

        const [main, north] = report().castles

        // 2,700 decoration less 150 riot and 50 sickness is 2,500 order, and productivity grows by its square root over 50.
        expect(main).toMatchObject({ publicOrder: 2500, productivity: 200, guards: 640, population: 1210 })
        expect(north, "a castle the game sent no figures for").toMatchObject({ publicOrder: null, productivity: null, guards: null, population: null })
    })

    test("gives each castle's open-gate count and what its next opening costs, and nothing when the game didn't list the count", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        const dcl = castleList({})
        dcl.C[0].AI[0].OGC = 1
        emit("dcl", dcl)

        const [main, north] = report().castles

        expect(main.openGate, "the second opening of the week, as the game's price table has it").toEqual({ count: 1, sixHours: 1110, twelveHours: 1720 })
        expect(north.openGate).toBeNull()
        expect(ReadBack.safeParse(report()).error).toBeUndefined()
    })

    test("shrinks productivity under negative public order", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleList({ NDP: 0, R: 400, S: 0 }))

        // 1 / (√400 / 50 + 1) = 1 / 1.4
        expect(report().castles[0]).toMatchObject({ publicOrder: -400, productivity: 71 })
    })

    test("stays a snapshot the app accepts, and small enough for forty castles", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castleList({ NDP: 2700, R: 150, S: 50, GRD: 640, P: 1210 }))

        const snapshot = report()

        expect(ReadBack.safeParse(snapshot).error).toBeUndefined()
        expect(JSON.stringify(snapshot.castles[0]).length * READ_BACK_MAX_CASTLES).toBeLessThan(40_000)
    })
})

describe("each castle's travelling and wounded units in the snapshot", () => {
    const north = [4, 658, 562, 1000002, ME, 8, 8, 7, 7, 2, "North Post"]
    const none = { defenders: [], attackers: [], defenceTools: [], attackTools: [] }
    function listed(hospital) {
        const game = session()
        const dcl = structuredClone(castleLists.dcl)
        Object.assign(dcl.C[0].AI[0], hospital && { HI: hospital })
        game.emit("gcl", castleLists.gcl)
        game.emit("dcl", dcl)
        return game
    }

    test("counts the troops and tools on a castle's own marches, out and home, by what they do", () => {
        const { emit, report } = listed()
        emit("gam", { O: owners, M: [
            march({ id: 1, army: { GA: { L: [[271, 100], [950, 10]], M: [[271, 50]], R: [], RW: [[220, 7]] } } }),
            march({ id: 2, to: ME, SID: -1, source: [2, 5, 6, 77, -1], target: myKeep, army: { A: [[271, 30], [110, 2]] } }),
            march({ id: 3, source: north, army: { GA: { L: [[272, 40]] } } }),
            march({ id: 4, from: 3, to: ME, target: myKeep, army: { GA: { L: [[271, 999]] } } }),
        ] })

        const [main, post, storm] = report().castles

        expect(main.travelling).toEqual({
            defenders: [{ wodID: 220, amount: 7 }], attackers: [{ wodID: 271, amount: 180 }],
            defenceTools: [{ wodID: 110, amount: 2 }], attackTools: [{ wodID: 950, amount: 10 }],
        })
        expect(post.travelling).toEqual({ ...none, attackers: [{ wodID: 272, amount: 40 }] })
        expect(storm.travelling).toEqual(none)
        expect(ReadBack.safeParse(report()).error).toBeUndefined()
    })

    test("counts marches the snapshot's own list has no room for", () => {
        const { emit, report } = listed()
        emit("gam", { O: owners, M: Array.from({ length: 80 }, (_, i) => march({ id: i + 1, army: { GA: { L: [[271, 10]] } } })) })

        expect(report().castles[0].travelling.attackers).toEqual([{ wodID: 271, amount: 800 }])
    })

    test("doesn't count a march home twice once the game has listed the castle after it landed", () => {
        const { emit, report } = listed()
        emit("gam", { O: owners, M: [march({ id: 2, to: ME, SID: -1, source: [2, 5, 6, 77, -1], target: myKeep, army: { A: [[271, 30]] } })] })
        vi.setSystemTime(NOW + 502_000)
        expect(report().castles[0].travelling.attackers, "landed, but not in the castle's units yet").toEqual([{ wodID: 271, amount: 30 }])

        emit("dcl", castleLists.dcl)
        expect(report().castles[0].travelling).toEqual(none)
    })

    test("counts troops on their way from another kingdom at the castle that gets them, until the game lists them there", () => {
        const { emit, report } = listed()
        emit("kpi", { UL: [], RT: [], UT: [{ KID: 4, RS: 600, I: [[271, 250]] }] })
        expect(report().castles[2].travelling.attackers).toEqual([{ wodID: 271, amount: 250 }])

        vi.setSystemTime(NOW + 601_000)
        emit("dcl", castleLists.dcl)
        expect(report().castles[2].travelling).toEqual(none)
    })

    test("lists the wounded, none as empty, and says when the game didn't list the hospital", () => {
        const wounded = hospital => listed(hospital).report().castles[0].wounded
        expect(wounded([[271, 47], [220, 124]])).toEqual({ defenders: [{ wodID: 220, amount: 124 }], attackers: [{ wodID: 271, amount: 47 }] })
        expect(wounded([])).toEqual({ defenders: [], attackers: [] })
        expect(wounded()).toBeNull()
    })
})

describe("the defence's troops, courtyard and flank slots in the snapshot", () => {
    const legendskills = [
        { skillID: "505", effectType: "additionalUnitAmountOnFlank", totalEffectValue: "30" },
        { skillID: "506", effectType: "additionalDefenseToolSlotFlank", totalEffectValue: "1" },
    ]

    test("counts the defenders in the defence read's own storage, not in an older castle list", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dcl", castlesWithTroops())
        emit("dfc", { ...dfc, gui: { I: [[220, 300], [222, 700], [271, 50], [110, 5]] } })

        const { defence } = report()

        expect(defence.defenders).toBe(1000)
        expect(defence.defenderUnits).toEqual([{ wodID: 222, amount: 700 }, { wodID: 220, amount: 300 }])
        expect(defence.tools).toEqual([{ wodID: 110, amount: 5 }])
    })

    test("lists the courtyard's tool slots", () => {
        const { emit, report } = session()
        emit("gcl", castleLists.gcl)
        emit("dfc", { ...dfc, dfk: { ...dfc.dfk, S: [[622, 40], [-1, 0], [-1, 0]] } })

        expect(report().defence.courtyard.slots).toEqual([{ wodID: 622, amount: 40 }, null, null])
    })

    test("says a flank has its fifth slot once the account has the legendary skill for it", () => {
        const { emit, report } = session({ legendskills })
        emit("gcl", castleLists.gcl)
        emit("dfc", dfc)
        emit("skl", { SID: [505] })
        expect(report().defence.wall.extraFlankSlot).toBe(false)

        emit("skl", { SID: [505, 506] })
        expect(report().defence.wall.extraFlankSlot).toBe(true)
    })
})

describe("the Khan camp's figures in the rage bar", () => {
    const camp = (id, difficulty, rage) => ({ eventAutoScalingCampID: String(id), difficultyID: String(difficulty), camplevel: "113", playerRageCap: "2460", generatedRagePerAttack: String(rage), chanceForCriticalRageGeneration: "12" })
    // Two difficulties share the captured camp's level and cap and differ in the rage a hit earns.
    const eventAutoScalingCamps = [camp(1137, 309, 220), camp(1153, 310, 230), { ...camp(1001, 301, 85), camplevel: "105", playerRageCap: "1500", chanceForCriticalRageGeneration: "0" }]
    const state = { rage: 1426, needed: 2460, campLevel: 113, lastGain: 1426, lastGainAt: NOW - 5000, eventRunning: true, hold: undefined }

    test("reads the rage a hit earns and the chance of a critical hit from the camp on the map", () => {
        const { emit, report } = session({ eventAutoScalingCamps })
        require("../khanRage.js").shareKhanRage(() => state)
        emit("gam", khan.gam[1].payload)

        expect(report().khanRage).toMatchObject({ baseRage: 230, critChance: 12 })
    })

    test("knows the critical chance before the camp is on the map, which every difficulty of a level shares", () => {
        const { report } = session({ eventAutoScalingCamps })
        require("../khanRage.js").shareKhanRage(() => state)

        expect(report().khanRage).toMatchObject({ baseRage: null, critChance: 12 })
    })

    test("counts the rage tools in the main castle's storage once the defence is read", () => {
        const { emit, report } = session({ eventAutoScalingCamps })
        require("../khanRage.js").shareKhanRage(() => state)
        emit("gcl", castleLists.gcl)
        expect(report().khanRage.rageTools).toBeNull()

        emit("dfc", { ...dfc, gui: { I: [[106, 40], [563, 2], [110, 9]] } })
        const snapshot = report()

        expect(snapshot.khanRage.rageTools).toEqual([{ wodID: 106, amount: 40 }, { wodID: 563, amount: 2 }])
        expect(ReadBack.safeParse(snapshot).error).toBeUndefined()
    })
})
