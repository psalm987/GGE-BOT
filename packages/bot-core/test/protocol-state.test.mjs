import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

afterEach(() => vi.useRealTimers())

const ME = 7
/** A `gam` movement entry: by default the player's own march home, 60 s long and 30 s in. */
const march = ({ id = 42, from = ME, to = ME, ...m } = {}, rest = {}) => ({
    M: { MID: id, T: 0, KID: 0, OID: from, SID: from, TID: to, TT: 60, PT: 30, TA: [1, 3, 4, 100], SA: [1, 0, 0, 200], ...m },
    ...rest,
})

function movementsBot() {
    const { mod, bot } = loadModule("protocols.js", { items: { units: [{ wodID: 10 }] } })
    const seen = { return: [], ended: [] }
    for (const name of Object.keys(seen))
        mod.movementEvents.on(name, movement => seen[name].push(movement.id))
    const gam = (...marches) => bot.xtHandler.emit("gam", { M: marches, O: [] }, 0)
    return { mod, bot, seen, gam }
}

describe("a movement the game removes", () => {
    test("dms is the game's delete-message reply: a numeric MID neither throws nor ends a march", () => {
        const { mod, bot, seen, gam } = movementsBot()
        gam(march())

        expect(() => bot.xtHandler.emit("dms", { MID: 42 }, 0)).not.toThrow()

        expect(mod.movements.map(m => m.id)).toEqual([42])
        expect(seen).toEqual({ return: [], ended: [] })
    })

    test("mrm ends the movement it names: ended for any movement, return only for a march home", () => {
        const { mod, bot, seen, gam } = movementsBot()
        gam(march({ id: 42 }), march({ id: 43, to: 98 }))

        bot.xtHandler.emit("mrm", { MID: 43 }, 0)
        expect(seen).toEqual({ return: [], ended: [43] })

        bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        expect(seen).toEqual({ return: [42], ended: [43, 42] })
        expect(mod.movements).toEqual([])
    })

    test("an mrm for a movement the bot doesn't know, or a refused one, changes nothing", () => {
        const { mod, bot, seen, gam } = movementsBot()
        gam(march())

        bot.xtHandler.emit("mrm", { MID: 99 }, 0)
        bot.xtHandler.emit("mrm", { MID: 42 }, 114)

        expect(mod.movements.map(m => m.id)).toEqual([42])
        expect(seen).toEqual({ return: [], ended: [] })
    })

    test("a march that runs its course ends once, even when the game also removes it", async () => {
        vi.useFakeTimers()
        const { bot, seen, gam } = movementsBot()
        gam(march())

        await vi.advanceTimersByTimeAsync(45_000)
        bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        await vi.advanceTimersByTimeAsync(60_000)

        expect(seen).toEqual({ return: [42], ended: [42] })
    })
})

const castleList = (...castles) => ({ C: [{ KID: 0, AI: castles.map(castle => ({ gpa: {}, ...castle })) }] })
/** Joins castle 100 of kingdom 0 the way setCastle does, answering its `jca` with a `jaa`. */
async function joinCastle(mod, bot, castle = mod.castles[0]) {
    const joined = mod.setCastle(castle, () => "done")
    await new Promise(resolve => setImmediate(resolve))
    bot.xtHandler.emit("jaa", { KID: castle.kingdomID, grc: { KID: castle.kingdomID, AID: castle.id }, gca: {} }, 0)
    return joined
}

describe("castle updates", () => {
    const amounts = list => list.map(unit => [unit.unitInfo.wodID, unit.amount])

    test("hru puts the castle's new unit counts on the castle", async () => {
        const { mod, bot } = loadModule("protocols.js", { items: { units: [{ wodID: 10 }, { wodID: 11 }] } })
        bot.xtHandler.emit("dcl", castleList({ AID: 100, AC: [[10, 5]] }), 0)
        await joinCastle(mod, bot)

        bot.xtHandler.emit("hru", { gui: { I: [[10, 9], [11, 2]], HI: [[10, 1]] } }, 0)

        expect(amounts(mod.castles[0].unitInventory)).toEqual([[10, 9], [11, 2]])
        expect(amounts(mod.castles[0].hospitalInventory)).toEqual([[10, 1]])
    })

    test("an hru without gui keeps the units and still passes its gcu on", async () => {
        const { mod, bot } = loadModule("protocols.js", { items: { units: [{ wodID: 10 }] } })
        bot.xtHandler.emit("dcl", castleList({ AID: 100, AC: [[10, 5]] }), 0)
        await joinCastle(mod, bot)

        expect(() => bot.xtHandler.emit("hru", { gcu: { C1: 1234, C2: 5 } }, 0)).not.toThrow()

        expect(amounts(mod.castles[0].unitInventory)).toEqual([[10, 5]])
        expect(mod.resources.coins).toBe(1234)
    })

    test("an update that leaves out a building flag keeps it, and one that sends it changes it", () => {
        const { mod, bot } = loadModule("protocols.js")
        bot.xtHandler.emit("dcl", castleList({ AID: 100, B: 1, WS: 1, DW: 1, H: 1 }), 0)

        bot.xtHandler.emit("dcl", castleList({ AID: 100, W: 50 }), 0)
        expect(mod.castles[0]).toMatchObject({ hasBarracks: true, hasSiegeWorkshop: true, hasDefenseWorkshop: true, hasHospital: true, wood: 50 })

        bot.xtHandler.emit("dcl", castleList({ AID: 100, H: 0 }), 0)
        expect(mod.castles[0]).toMatchObject({ hasBarracks: true, hasHospital: false })
    })
})

describe("a castle join keeps the castle's ground plan", () => {
    const items = { buildings: [{ wodID: 200, width: "20", height: "20" }, { wodID: 263, level: "1", width: "5", height: "5" }] }
    const building = [263, 41, 3, 7, 0, 0, 0, 100, 100, 100, 0]
    const gca = { BD: [building], BG: [[200, 1, 0, 0, 0]], T: [[402, 9, 0, 0, 0, 0, 0, 100, 100, 100, 0]], scl: { OIDL: [41, -1] } }
    async function joined(reply) {
        const { mod, bot } = loadModule("protocols.js", { items })
        bot.xtHandler.emit("dcl", castleList({ AID: 100 }), 0)
        const done = mod.ClientCommands.joinCastle(100, 0)
        await new Promise(resolve => setImmediate(resolve))
        bot.xtHandler.emit("jaa", reply, 0)
        return { mod, bot, result: await done }
    }

    test("the layout, the build queue and the old building list all come from one join", async () => {
        const { mod, result } = await joined({ KID: 0, grc: { KID: 0, AID: 100, W: 500 }, gca })
        const castle = mod.castles[0]

        expect(result).toBe(0)
        expect(castle.layout.buildings).toMatchObject([{ wodID: 263, objectID: 41, x: 3, y: 7, state: 0 }])
        expect(castle.layout.grounds).toEqual([{ wodID: 200, objectID: 1, x: 0, y: 0, rotation: 0 }])
        expect(castle.layout.towers.map(t => t.objectID)).toEqual([9])
        expect(castle.buildingSlots).toEqual([41, -1])
        expect(castle.buildings.map(b => [b.wodID, b.ownerID])).toEqual([[263, 41]])
        expect(castle.wood).toBe(500)
        expect(castle.layoutAt).toBeGreaterThan(0)
    })

    test("a stock update without a ground plan keeps the layout", async () => {
        const { mod, bot } = await joined({ KID: 0, grc: { KID: 0, AID: 100 }, gca })

        bot.xtHandler.emit("dcl", castleList({ AID: 100, W: 9 }), 0)

        expect(mod.castles[0].wood).toBe(9)
        expect(mod.castles[0].layout.buildings).toHaveLength(1)
    })

    test("a refused join resolves to the game's code and keeps the castle as it was", async () => {
        const { mod, bot } = loadModule("protocols.js", { items })
        bot.xtHandler.emit("dcl", castleList({ AID: 100, W: 5 }), 0)
        const done = mod.ClientCommands.joinCastle(100, 0)
        await new Promise(resolve => setImmediate(resolve))
        bot.xtHandler.emit("jaa", {}, 53)

        expect(await done).toBe(53)
        expect(mod.castles[0].wood).toBe(5)
        expect(mod.castles[0].layout).toBeUndefined()
    })
})

describe("which castle the bot is in", () => {
    function twoCastles() {
        const { mod, bot } = loadModule("protocols.js")
        bot.xtHandler.emit("dcl", castleList({ AID: 100 }, { AID: 101 }), 0)
        const joins = () => bot.sent.filter(([cmd]) => cmd == "jca").map(([, req]) => req.CID)
        /** Runs a command in `castle`, answering the join when one is sent. */
        const runIn = async castle => {
            const before = joins().length
            const done = mod.setCastle(castle, () => "ran")
            await new Promise(resolve => setImmediate(resolve))
            if (joins().length > before)
                bot.xtHandler.emit("jaa", { KID: 0, grc: { KID: 0, AID: castle.id }, gca: {} }, 0)
            return done
        }
        const [first, second] = mod.castles
        return { mod, bot, joins, runIn, first, second }
    }

    test("a castle the bot is in is not joined again", async () => {
        const { joins, runIn, first } = twoCastles()
        await runIn(first)
        await runIn(first)
        expect(joins()).toEqual([100])
    })

    test("the game moving the player into another area unasked means the castle is joined again", async () => {
        const { bot, joins, runIn, first } = twoCastles()
        await runIn(first)

        bot.xtHandler.emit("jaa", { KID: 0, grc: { KID: 0, AID: 101 }, gca: {} }, 0)
        await runIn(first)
        bot.xtHandler.emit("jaa", { KID: 10, T: 15, grc: { KID: 10, AID: 55 }, gca: {} }, 0)
        await runIn(first)

        expect(joins()).toEqual([100, 100, 100])
    })

    test("being moved into a castle counts as being in it", async () => {
        const { bot, joins, runIn, second } = twoCastles()
        bot.xtHandler.emit("jaa", { KID: 0, grc: { KID: 0, AID: 101 }, gca: {} }, 0)
        await runIn(second)
        expect(joins()).toEqual([])
    })

    test("a refusal with NOT_IN_OWNED_CASTLE, or a plugin forgetting the castle, means it is joined again", async () => {
        const { mod, bot, joins, runIn, first } = twoCastles()
        await runIn(first)

        bot.xtHandler.emit("notInOwnedCastle", "bup")
        await runIn(first)
        mod.forgetCurrentCastle()
        await runIn(first)

        expect(joins()).toEqual([100, 100, 100])
    })

    test("a join over 2 minutes old is made again, since the game forgets it without saying so", async () => {
        vi.useFakeTimers({ toFake: ["Date"] })
        const { joins, runIn, first } = twoCastles()
        await runIn(first)

        vi.setSystemTime(Date.now() + 2 * 60 * 1000)
        await runIn(first)
        expect(joins()).toEqual([100])

        vi.setSystemTime(Date.now() + 1)
        await runIn(first)
        expect(joins()).toEqual([100, 100])
    })

    test("a command that works from any castle leaves the castle the bot is in", async () => {
        const { mod, joins, runIn, first } = twoCastles()
        await runIn(first)
        await mod.setCastle(undefined, () => "map look")
        await runIn(first)
        expect(joins()).toEqual([100])
    })

    test("the production lists a castle join carries are kept per castle and list", () => {
        vi.useFakeTimers({ toFake: ["Date"] })
        vi.setSystemTime(1_800_000_000_000)
        const { mod, bot } = twoCastles()
        const barracks = { LID: 0, QS: [{ SI: { RUT: -1 } }], PS: {} }
        const hospital = { LID: 2, PIDL: [[-1]] }

        bot.xtHandler.emit("jaa", { KID: 0, grc: { KID: 0, AID: 101 }, gca: {}, spl0: barracks, spl2: hospital, spl3: "junk" }, 0)

        expect(mod.castleQueue(0, 101, 0)).toEqual({ spl: barracks, at: 1_800_000_000_000 })
        expect(mod.castleQueue(0, 101, 2)).toEqual({ spl: hospital, at: 1_800_000_000_000 })
        expect(mod.castleQueue(0, 101, 1)).toBeUndefined()
        expect(mod.castleQueue(0, 100, 0)).toBeUndefined()
    })
})

describe("a movement with no map position", () => {
    test("a source with no position reads as an empty place, and the rest of the movement list is still read", () => {
        const { mod, gam } = movementsBot()

        gam(march({ id: 1, SA: undefined }), march({ id: 2 }))

        expect(mod.movements.map(m => m.id)).toEqual([1, 2])
        expect(mod.movements[0].sourceAttack.extraData).toEqual([])
    })

    test("a target with no position is a Blade Coast island attack: kept apart, so no plugin and no march list sees it", async () => {
        vi.useFakeTimers({ now: 1_800_000_000_000 })
        const { mod, bot, gam } = movementsBot()
        const blade = require("../bladeMovements.js")
        const outgoing = []
        mod.movementEvents.on("outgoing", movement => outgoing.push(movement.id))

        gam(march({ id: 1, TA: undefined, SA: undefined }), march({ id: 2 }), march({ id: 3, TA: undefined, TT: 600, PT: 0 }))

        expect(mod.movements.map(m => m.id)).toEqual([2])
        await vi.advanceTimersByTimeAsync(0)
        expect(outgoing).toEqual([2])
        expect(blade.underway()).toEqual([{ id: 1, landsAt: 1_800_000_030_000 }, { id: 3, landsAt: 1_800_000_600_000 }])

        bot.xtHandler.emit("mrm", { MID: 3 }, 0)
        expect(blade.underway().map(m => m.id)).toEqual([1])
        await vi.advanceTimersByTimeAsync(30_000)
        expect(blade.underway()).toEqual([])
    })
})

describe("replies that name no request", () => {
    const tick = () => new Promise(resolve => setImmediate(resolve))
    const sentOf = (bot, cmd) => bot.sent.filter(([sent]) => sent == cmd).map(([, req]) => req)

    test("two map looks at once each get their own reply, even when the first is refused", async () => {
        const { mod, bot } = loadModule("protocols.js")
        const here = mod.ClientCommands.preSpyInfo(1, 2, 0, false)
        const there = mod.ClientCommands.preSpyInfo(3, 4, 0, false)
        await tick()
        expect(sentOf(bot, "ssi")).toEqual([{ TX: 1, TY: 2, KID: 0 }])

        bot.xtHandler.emit("ssi", {}, 6)
        expect(await here).toEqual({ result: 6 })

        await tick()
        expect(sentOf(bot, "ssi")).toEqual([{ TX: 1, TY: 2, KID: 0 }, { TX: 3, TY: 4, KID: 0 }])
        bot.xtHandler.emit("ssi", { TX: 3, TY: 4, gaa: { KID: 0, AI: [[0, 3, 4]] } }, 0)
        expect(await there).toMatchObject({ result: 0, areaInfo: { x: 3, y: 4 } })
    })

    test("a map look expects an empty spot, so its refusal is not logged by the connection", async () => {
        const quiet = []
        const bot = fakeBot()
        const waitForResult = bot.waitForResult
        bot.waitForResult = (key, timeout, filter, quietErrors) => (quiet.push([key, quietErrors]), waitForResult(key, timeout, filter))
        const { mod } = loadModule("protocols.js", { bot })
        const look = mod.ClientCommands.preSpyInfo(1, 2, 0, false)
        await tick()
        bot.xtHandler.emit("ssi", {}, 6)
        await look

        expect(quiet).toEqual([["ssi", ["INVALID_POSITION"]]])
    })

    test.each([
        ["kgt", "kingdomUnitTransfer", [1, 0, 4, [["W", 10]]]],
        ["kut", "kingdomTroopTransfer", [1, 0, 10, [[546, 81]]]],
        ["msk", "skipResourceTransfer", ["MS5", 10, 1]],
    ])("%s goes out only after the one before it is answered, and each caller gets its own result", async (cmd, call, args) => {
        const { mod, bot } = loadModule("protocols.js")
        const first = mod.ClientCommands[call](...args)
        const second = mod.ClientCommands[call](...args)
        await tick()
        expect(sentOf(bot, cmd)).toHaveLength(1)

        bot.xtHandler.emit(cmd, {}, 293)
        expect(await first).toBe(293)
        await tick()
        expect(sentOf(bot, cmd)).toHaveLength(2)
        bot.xtHandler.emit(cmd, {}, 0)
        expect(await second).toBe(0)
    })

    test("a camp skip waiting for its reply passes over an msd that carries no camp", async () => {
        const { mod, bot } = loadModule("protocols.js")
        const skip = mod.ClientCommands.skipTarget(29, 694, 525, 0, "MS5")
        await tick()

        expect(() => bot.xtHandler.emit("msd", {}, 0)).not.toThrow()
        bot.xtHandler.emit("msd", { AI: [29, 694, 525] }, 0)

        expect(await skip).toMatchObject({ result: 0, areaInfo: { type: 29, x: 694, y: 525 } })
    })

    test("kut moves troops between kingdoms as the client sends it", async () => {
        const { mod, bot } = loadModule("protocols.js")
        mod.ClientCommands.kingdomTroopTransfer(1234, 0, 10, [[546, 81], [507, 104]])
        await tick()
        expect(bot.sent).toEqual([["kut", { SCID: 1234, SKID: 0, TKID: 10, CID: -1, A: [[546, 81], [507, 104]] }]])
    })

    test("a kut refused for having no troops is the caller's to handle", async () => {
        const quiet = []
        const bot = fakeBot()
        const waitForResult = bot.waitForResult
        bot.waitForResult = (key, timeout, filter, ...handled) => (quiet.push([key, ...handled]), waitForResult(key, timeout, filter))
        const { mod } = loadModule("protocols.js", { bot })
        const sent = mod.ClientCommands.kingdomTroopTransfer(1234, 0, 10, [[614, 50]])
        await tick()
        bot.xtHandler.emit("kut", {}, 100)
        expect(await sent).toBe(100)
        expect(quiet).toEqual([["kut", ["MOVEMENT_HAS_NO_UNITS"], true]])
    })

    test("a task that fails does not hold up the next one in its line", async () => {
        const { mod } = loadModule("protocols.js")
        const turn = mod.oneAtATime()
        const failed = turn(() => Promise.reject(new Error("TIMED_OUT")))
        const next = turn(async () => "sent")
        await expect(failed).rejects.toThrow("TIMED_OUT")
        expect(await next).toBe("sent")
    })

    test("the lines plugins share are exported", () => {
        const { mod } = loadModule("protocols.js")
        for (const turn of ["lookTurn", "shopTurn", "goodsTransferTurn", "troopTransferTurn", "kingdomSkipTurn"])
            expect(mod[turn], turn).toBeTypeOf("function")
    })
})

describe("when a march counts as over", () => {
    test("10 s after the game's time, since the game removes it a few seconds late and refuses the commander until then", async () => {
        vi.useFakeTimers()
        const { seen, gam } = movementsBot()
        gam(march({ TT: 60, PT: 30 }))

        await vi.advanceTimersByTimeAsync(39_999)
        expect(seen.return).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(seen.return).toEqual([42])
    })

    test("an army stationed at an ally stays until its stay is over: TWD the whole stay, PWD the part already over", async () => {
        vi.useFakeTimers()
        const { seen, gam } = movementsBot()
        gam(march({ id: 1, T: 1, to: 98, TT: 60, PT: 660 }, { UM: { TWD: 3600, PWD: 600 } }),
            march({ id: 2, T: 1, to: 98, TT: 60, PT: 20 }, { UM: { TWD: 3600, PWD: 0 } }))

        await vi.advanceTimersByTimeAsync(3_009_999)
        expect(seen.ended).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(seen.ended, "standing there 600 s of 3600 s: over in 3000 s").toEqual([1])
        await vi.advanceTimersByTimeAsync(3_649_999 - 3_010_000)
        expect(seen.ended).toEqual([1])
        await vi.advanceTimersByTimeAsync(1)
        expect(seen.ended, "still marching for 40 s, then 3600 s there").toEqual([1, 2])
    })

    const home = { KID: 0, AI: [{ AID: 100, AC: [[10, 5]], gpa: {} }] }
    const stationed = march({ TT: 60, PT: 30 }, { A: [[10, 20]] })
    const unitsAtHome = mod => mod.castles[0].unitInventory.map(unit => unit.amount)

    test("a march home adds its troops to a castle list read before it landed", async () => {
        vi.useFakeTimers()
        const { mod, bot, gam } = movementsBot()
        bot.xtHandler.emit("dcl", { C: [home] }, 0)
        gam(stationed)

        await vi.advanceTimersByTimeAsync(40_000)

        expect(unitsAtHome(mod)).toEqual([25])
    })

    test("a castle list read after it landed already counts the troops, so they are not added twice", async () => {
        vi.useFakeTimers()
        const { mod, bot, gam } = movementsBot()
        gam(stationed)

        await vi.advanceTimersByTimeAsync(35_000)
        bot.xtHandler.emit("dcl", { C: [{ ...home, AI: [{ ...home.AI[0], AC: [[10, 25]] }] }] }, 0)
        await vi.advanceTimersByTimeAsync(5_000)

        expect(unitsAtHome(mod)).toEqual([25])
    })
})

describe("a commander's bonuses", () => {
    const items = {
        effects: [
            { effectID: 1, effectTypeID: 10, capID: 100 },
            { effectID: 2, effectTypeID: 10, capID: 100 },
            { effectID: 3, effectTypeID: 20, areaTypeID: "2" },
            { effectID: 4, effectTypeID: 30, isPvPFight: 1 },
            { effectID: 5, effectTypeID: 30, isPvEFight: 1 },
        ],
        effecttypes: [{ effectTypeID: 10, name: "attackBonus" }, { effectTypeID: 20, name: "lootBonus" }, { effectTypeID: 30, name: "speedBonus" }],
        effectCaps: [{ capID: 100, maxTotalBonus: 50 }],
        generalSkills: [{ skillID: 900, effects: "1&20,3&5" }],
        equipment_effects: [{ equipmentEffectID: 7001, effectID: 1, ignoreCap: 0 }, { equipmentEffectID: 7002, effectID: 2, ignoreCap: 1 }],
        relicEffects: [{ id: 8001, effectID: 1 }],
        gems: [{ gemID: 600, effects: "1&10", setID: 0 }],
        equipment_sets: [{ setID: 55, neededItems: 2, effects: "7001&15" }],
    }
    /** Gear as the game sends it: [id, slot, wearer, rarity, graphic, effects, uniqueID, setID, enchantment, duration, gemID, type, relic]. */
    const gear = ({ effects = [], setID = 0, gemID = -1, type = 0, relic } = {}) => [1, 0, 0, 0, 0, effects, 0, setID, 0, 0, gemID, type, relic]
    const commander = (lord, generals) => {
        const { mod, bot } = loadModule("protocols.js", { items })
        if (generals)
            bot.xtHandler.emit("gie", { G: generals }, 0)
        return { lord: new mod.ClassTypes.Lord({ ID: 1, VIS: 0, ...lord }), bot }
    }

    test("the assigned general's unlocked skills count, including bonuses for one kind of target", () => {
        const { lord } = commander({ GID: 3 }, [{ GID: 3, SIDS: [900] }, { GID: 4, SIDS: [] }])

        expect(lord.effects).toEqual({ attackBonus: 20 })
        expect(lord.getEffects(2)).toEqual({ attackBonus: 20, lootBonus: 5 })
    })

    test("a generals list that comes after the commanders still counts", () => {
        const { lord, bot } = commander({ GID: 3 })
        expect(lord.effects).toEqual({})

        bot.xtHandler.emit("gie", { G: [{ GID: 3, SIDS: [900] }] }, 0)

        expect(lord.effects).toEqual({ attackBonus: 20 })
    })

    test("bonuses sharing a cap are capped together, gems and gear sets count, and gear that ignores the cap is added on top", () => {
        const { lord } = commander({
            GID: 3,
            EQ: [gear({ effects: [[7001, [5]]], setID: 55, gemID: 600 }), gear({ effects: [[7002, [8]]], setID: 55 })],
        }, [{ GID: 3, SIDS: [900] }])

        // Cap group 100: gear 5 + gem 10 + set 15 + general 20 = 50 of at most 50, then 8 that ignores the cap.
        expect(lord.effects).toEqual({ attackBonus: 58 })
    })

    test("a cap holds over the sum of a group", () => {
        const { lord } = commander({ EQ: [gear({ effects: [[7001, [40]]] }), gear({ effects: [[7001, [30]]] })] })
        expect(lord.effects).toEqual({ attackBonus: 50 })
    })

    test("a relic's effects and the commander's own effects from the game count", () => {
        const { lord } = commander({ EQ: [gear({ effects: [[8001, 0, [12]]], type: 3 })], E: [[2, [3], 0]] })
        expect(lord.effects).toEqual({ attackBonus: 15 })
    })

    test("PvP-only bonuses don't count against game targets, nor PvE-only ones against players; with no target both count", () => {
        const { lord } = commander({ E: [[4, [10], 0], [5, [7], 0]] })

        expect(lord.getEffects(2).speedBonus, "a baron").toBe(7)
        expect(lord.getEffects(1).speedBonus, "a player's castle").toBe(10)
        expect(lord.getEffects().speedBonus).toBe(17)
    })

    test("the Rift Raid portal is a game target, whose owner is an NPC: PvP-only bonuses don't count against it", () => {
        const { lord } = commander({ E: [[4, [10], 0], [5, [7], 0]] })

        expect(lord.getEffects(43).speedBonus).toBe(7)
    })
})

describe("market carts", () => {
    /** A crm frame: the client reads its A as one more map movement (CRMCommand, parseMapMovementArray). Type 4 is a market movement. */
    const crm = m => ({ A: march({ T: 4, ...m }, { MM: { C: 3, G: [["W", 300]] } }), O: [] })

    test("a crm reply is a market movement the bot lists and announces", async () => {
        const { mod, bot } = movementsBot()
        const outgoing = []
        mod.movementEvents.on("outgoing", movement => outgoing.push([movement.id, movement.type]))

        bot.xtHandler.emit("crm", crm({ id: 50, D: 0, TA: [1, 30, 40, 300], SA: [1, 0, 0, 200] }), 0)
        await new Promise(resolve => setImmediate(resolve))

        expect(mod.movements.map(m => m.id)).toEqual([50])
        expect(outgoing).toEqual([[50, 4]])
    })

    test("the carts' way back ends the trip out with the same id and is announced as a new movement", async () => {
        const { mod, bot, seen } = movementsBot()
        const outgoing = []
        mod.movementEvents.on("outgoing", movement => outgoing.push([movement.id, movement.sourceAttack.x]))

        bot.xtHandler.emit("crm", crm({ id: 50, D: 0, TA: [1, 30, 40, 300], SA: [1, 0, 0, 200] }), 0)
        await new Promise(resolve => setImmediate(resolve))
        bot.xtHandler.emit("crm", crm({ id: 50, D: 1, TA: [1, 0, 0, 200], SA: [1, 30, 40, 300] }), 0)
        await new Promise(resolve => setImmediate(resolve))

        expect(outgoing).toEqual([[50, 0], [50, 30]])
        expect(seen.ended).toEqual([50])
        expect(mod.movements.map(m => [m.id, m.sourceAttack.x])).toEqual([[50, 30]])
    })

    test("a refused crm makes no movement", async () => {
        const { mod, bot } = movementsBot()
        bot.xtHandler.emit("crm", {}, 2)
        await new Promise(resolve => setImmediate(resolve))
        expect(mod.movements).toEqual([])
    })
})

describe("syncMovements", () => {
    test("asks for the movement list and ends the player's own marches the game no longer lists", async () => {
        const { mod, bot, seen, gam } = movementsBot()
        bot.playerInfo.playerID = ME
        gam(march({ id: 42 }), march({ id: 43 }))
        await new Promise(resolve => setImmediate(resolve))
        const synced = mod.syncMovements()
        await new Promise(resolve => setImmediate(resolve))
        bot.xtHandler.emit("gam", { M: [march({ id: 43 })], O: [] }, 0)
        expect(await synced).toBe(true)
        expect(bot.sent.filter(([cmd]) => cmd == "gam")).toEqual([["gam", {}]])
        expect(seen.ended).toEqual([42])
        expect(mod.movements.map(m => m.id)).toEqual([43])
    })
})
