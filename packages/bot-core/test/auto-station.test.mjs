import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PluginCatalogEntry } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot, repo } = require("./harness/load.cjs")
const { PluginStatus, Notify, StatusUser, PluginMemory, BotAction } = require("../actions.json")
const en = require("../locales/en.json")
const stationFrames = require("./fixtures/protocol/station.json")
const gateFrames = require("./fixtures/protocol/open-gate-mos.json")
const costTables = require("./fixtures/protocol/cost-tables.json")
const dailyFrames = require("./fixtures/protocol/daily-20261121.json")

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const S = 1000
const ME = 7, ALLIANCE = 9, RAIDER = 1
const STATIONED_MID = stationFrames.recall_mcm.payload.MID
const { SID: KEEP, TX: ALLY_X, TY: ALLY_Y } = stationFrames.station_cds.payload
const ARCHER = 10, PIKE = 608, RAM = 611
/** How long a recalled army marches home, as the stand-in game's `mcm` reply says. */
const RETURN_MARCH = 120
/** The stand-in game frees a commander this long after its march home ends, as Lazy Lord's one capture saw. */
const GAME_FREES = 6

/** Soldiers and a tool as the items file has them: the archer hits harder than it defends, the pikeman the other way round. */
const units = [
    { wodID: ARCHER, role: "ranged", fightType: "0", meleeAttack: "0", rangeAttack: "40", meleeDefence: "10", rangeDefence: "20" },
    { wodID: PIKE, role: "melee", fightType: "0", meleeAttack: "15", rangeAttack: "0", meleeDefence: "50", rangeDefence: "45" },
    { wodID: RAM, typ: "Attack", toolCategory: "Basic", fightType: "0", gateBonus: "10" },
]

/** Our castles as `gcl` lists them: [kingdom, id, type, x, y, name]. The Keep is the fixture's station source. */
const CASTLES = [
    [0, KEEP, 1, 100, 200, "Ada's Keep"],
    [0, 2001, 4, 150, 250, "Ada's Outpost"],
    [10, 3001, 15, 40, 40, "Ada's Berimond Camp"],
]

/** An alliance member as `ain` lists it; `castles` are `AP` entries [kingdom, id, x, y, type]. */
/** A barracks list with nothing in production and two free slots, and a hospital whose two slots are free, as `spl` shows them. */
const IDLE_BARRACKS = { LID: 0, PS: {}, QS: [{ SI: { RUT: -1, VIP: 0 } }, { SI: { RUT: -1, VIP: 0 } }], RM: 0, TCT: 0 }
const IDLE_HOSPITAL = { LID: 2, PIDL: [[-1], [-1]] }
/** A barracks or hospital list `passed` seconds after it was shown: the order in production and each healing batch are that much nearer done. */
const listAfter = (spl, passed) => ({
    ...spl,
    ...(spl.PS?.RCT !== undefined && { PS: { ...spl.PS, RCT: Math.max(0, spl.PS.RCT - passed) } }),
    ...(Array.isArray(spl.PIDL) && { PIDL: spl.PIDL.map(([id, amount, left, ...rest]) => left === undefined ? [id] : [id, amount, Math.max(0, left - passed), ...rest]) }),
})

const member = (OID, N, RPT, castles) => ({ OID, N, AID: ALLIANCE, RPT, RNP: 0, AP: castles })
const ALLY = member(3, "Ally", 5 * 3600, [[0, 555, ALLY_X, ALLY_Y, 1]])

/**
 * Auto Station against a stand-in game. The real incoming-attack detector reads the `gam` frames; the game answers
 * `ain`, `cds`, `mcm`, `gam`, `dcl` and `mos` after 50 ms, the way `replies` say, and never when a reply is "silent".
 * Stationed troops leave their castle's list until their march home ends. A `cds` reply of "silent" is a command the
 * game never got; "gone" moves the troops out and never says so. With `mcmBare` the game calls an army home and its
 * reply names no march. `gam` lists the marches home under way. Each castle was joined at the start with nothing in
 * its barracks or hospital, unless `queues` is false. `busySends` lists each `cds` naming a commander the game still
 * holds: out with a station, or on its march home until GAME_FREES seconds after it ends. `awayAtSends` gives, for each
 * `cds`, how many commanders are away with troops counting the one it names: stationed, or on a march home not yet over.
 * `map` lists what a `gaa` read shows as [kingdom, x, y, area type, owner id], with each owner's alliance as `owners` has it.
 * `replies.ainAfter` gives how many ms each `ain` reply takes.
 */
function autoStation({ options = {}, members = [ALLY], inventory = { [ARCHER]: 200, [PIKE]: 300, [RAM]: 50 }, openGateCount = 0, openGateSeconds,
    rubies = 100_000, commanders = [{ ID: 1, VIS: 0, N: "Hal" }], replies = {}, alliance = ALLIANCE, stationMarch = 120, unitList = units, castles = CASTLES, queues = true,
    memory, away = [], loaded = true, map = [] } = {}) {
    vi.useFakeTimers()
    vi.setSystemTime(1_800_000_000_000)
    const bot = fakeBot()
    bot.playerInfo.playerID = ME
    bot.playerInfo.alliance = { id: alliance }
    bot.playerInfo.rubies = rubies
    bot.botConfig.plugins.autoStation = { state: true, ...options }
    if (memory)
        bot.botConfig.pluginMemory = { autoStation: memory }
    const owners = [{ OID: RAIDER, N: "Raider", AID: 2, AN: "Wolves" }, { OID: ME, N: "Ada", AID: alliance }, { OID: 3, N: "Ally", AID: ALLIANCE }]
    // The plugin's memory as the runner keeps it: what the last run left, then each write.
    const reports = [], notices = [], logs = [], snapshots = [], plans = [], actions = [], kept = structuredClone(memory ?? {})
    let recalls = 0
    const answer = (cmd, body, result = 0, after = 50) => setTimeout(() => bot.xtHandler.emit(cmd, body, result), after)
    // The real wait gives up after 5 times its timeout (ggeBot.js waitForReply); the stand-in does too.
    const wait = bot.waitForResult
    /** The refusals each wait said it handles itself, which the real connection then leaves out of the log. */
    const quiet = []
    bot.waitForResult = (key, timeout, filter, quietErrors, keepOnProblems) => (quiet.push([key, quietErrors, keepOnProblems]), Promise.race([wait(key, timeout, filter), new Promise((_, reject) => setTimeout(() => reject("TIMED_OUT"), timeout * 5))]))
    /** Each castle's barracks and hospital lists as the game holds them, with when they were shown. */
    const lists = new Map()
    let mid = STATIONED_MID
    const stationedAt = [], times = []
    const listed = { openGateCount, openGateSeconds, travelingUnits: undefined }
    const stockOf = new Map(castles.map(([, id]) => [id, { ...inventory }]))
    const marches = new Map()
    const heldUntil = new Map(), busySends = [], homeBy = new Map(), awayAtSends = [], marchesHome = []
    const move = ({ SID, A }, sign) => A.forEach(([wod, n]) => stockOf.get(SID)[wod] += sign * n)
    let joinedKingdom
    bot.xtHandler.on("jaa", (body, result) => result == 0 && (joinedKingdom = body.grc?.KID))
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        times.push([cmd, Date.now()])
        if (cmd == "ain")
            answer("ain", { A: { AID: p.AID, M: [member(ME, "Ada", 0, castles.map(([k, id, type, x, y]) => [k, id, x, y, type])), ...members] } }, 0, replies.ainAfter?.() ?? 50)
        if (cmd == "gaa" && replies.gaa != "silent") {
            const shown = map.filter(([k, x, y]) => k == p.KID && x >= p.AX1 && x <= p.AX2 && y >= p.AY1 && y <= p.AY2)
            answer("gaa", { KID: p.KID, AI: shown.map(([, x, y, type, owner]) => [type, x, y, 9000 + x, owner]), OI: owners.filter(o => shown.some(area => area[4] == o.OID)) })
        }
        if (cmd == "cds") {
            if ((heldUntil.get(p.LID) ?? -Infinity) > Date.now())
                busySends.push({ at: (Date.now() - START) / S, lord: p.LID, freeAt: (heldUntil.get(p.LID) - START) / S })
            const marchingHome = [...homeBy].filter(([, at]) => at > Date.now()).map(([lord]) => lord)
            awayAtSends.push(new Set([p.LID, ...[...marches.values()].map(station => station.LID), ...marchingHome]).size)
            // The game looks for the target in the kingdom of the castle the player is in, not the source castle's (live, India 1, 2026-12-08).
            if (joinedKingdom !== castles.find(([, id]) => id == p.SID)[0])
                return answer("cds", {}, 6)
            const refused = replies.cds?.(p)
            if (refused == "gone")
                move(p, -1)
            if (refused == "silent" || refused == "gone")
                return
            if (refused)
                return answer("cds", {}, refused)
            stationedAt.push([p.TX, p.TY])
            move(p, -1)
            marches.set(mid, p)
            heldUntil.set(p.LID, Infinity)
            const [, , type, x, y, castleName] = castles.find(([, id]) => id == p.SID)
            answer("cds", { gcu: { C1: 0, C2: rubies }, O: [], A: { M: { MID: mid++, T: 1, KID: 0, OID: ME, SID: ME, TID: 3, TT: stationMarch, PT: 0, HBW: -1, TA: [1, p.TX, p.TY, 555], SA: [type, x, y, p.SID, 0, 0, 0, 0, 0, 0, castleName] }, UM: { L: { ID: p.LID } } } }, 0, replies.cdsAfter?.(p))
        }
        if (cmd == "mcm" && replies.mcm == "silent")
            return
        const refusal = cmd == "mcm" ? typeof replies.mcm == "function" ? replies.mcm(recalls++) : replies.mcm : undefined
        if (refusal)
            answer("mcm", {}, refusal)
        else if (cmd == "mcm") {
            const march = marches.get(p.MID)
            if (march) {
                setTimeout(() => move(march, 1), RETURN_MARCH * S + 50)
                heldUntil.set(march.LID, Date.now() + 50 + (RETURN_MARCH + GAME_FREES) * S)
                homeBy.set(march.LID, Date.now() + 50 + RETURN_MARCH * S)
            }
            marches.delete(p.MID)
            const home = { MID: p.MID, T: 2, KID: 0, OID: ME, SID: 3, TID: ME, TT: RETURN_MARCH, PT: 0, HBW: -1, TA: [1, 100, 200, KEEP], SA: [1, ALLY_X, ALLY_Y, 555] }
            if (march)
                marchesHome.push({ home, lord: march.LID, from: Date.now() + 50 })
            answer("mcm", replies.mcmBare ? {} : { A: { M: home } })
        }
        if (cmd == "gam" && replies.gam != "silent")
            answer("gam", { O: owners, M: [...away.map(({ id, castle = 0, lord = 1 }) => {
                const [KID, cid, areaType, x, y] = castles[castle]
                return { M: { MID: id, T: 1, KID, OID: ME, SID: ME, TID: 3, TT: stationMarch, PT: stationMarch + 600, HBW: -1, TA: [1, ALLY_X, ALLY_Y, 555], SA: [areaType, x, y, cid] },
                    UM: { L: { ID: lord }, TWD: 12 * 3600, PWD: 600 } }
            }), ...marchesHome.filter(({ from }) => Date.now() < from + RETURN_MARCH * S)
                .map(({ home, lord, from }) => ({ M: { ...home, PT: Math.max(0, (Date.now() - from) / S) }, UM: { L: { ID: lord } } }))] })
        if (cmd == "dcl" && replies.dcl != "silent")
            answer("dcl", typeof replies.dcl == "function" ? replies.dcl(castleList()) : castleList())
        if (cmd == "jca" && replies.jca != "silent") {
            if (replies.jca)
                return answer("jaa", {}, replies.jca)
            const held = lists.get(castles.findIndex(([k, id]) => k == p.KID && id == p.CID)) ?? { barracks: IDLE_BARRACKS, hospital: IDLE_HOSPITAL, at: Date.now() }
            const passed = (Date.now() - held.at) / S
            answer("jaa", { KID: p.KID, grc: { KID: p.KID, AID: p.CID }, gca: { BD: [], scl: { OIDL: [] } }, gpa: {},
                ...(held.barracks && { spl0: listAfter(held.barracks, passed) }), ...(held.hospital && { spl2: listAfter(held.hospital, passed) }) })
        }
        const mos = cmd == "mos" ? replies.mos ?? 0 : undefined
        if (cmd == "mos" && mos != "silent")
            answer("mos", (replies.mosBody ?? (body => body))({ gcu: { C1: 0, C2: rubies }, CID: p.CID, KID: p.KID, RPT: p.CD == 0 ? 6 * 3600 : 12 * 3600 }), mos)
    }
    const parentPort = {
        postMessage: ([action, payload]) => action == PluginStatus ? reports.push(payload) : action == Notify ? notices.push(payload)
            : action == StatusUser ? (snapshots.push(structuredClone(payload.readBack)), plans.push(structuredClone(payload.autoStation)))
            : action == PluginMemory ? payload.value === null ? delete kept[payload.key] : kept[payload.key] = payload.value
            : action == BotAction ? actions.push({ ...payload, nextLogIndex: logs.length }) : undefined,
        on() {},
    }
    for (const level of ["log", "warn", "info", "error"])
        vi.spyOn(console, level).mockImplementation((...args) => logs.push(args))
    const kingdoms = [...new Set([0, 10, ...castles.map(([kingdom]) => kingdom)])]
    loadModule("plugins/autoStation.js", { bot, parentPort, items: { units: unitList }, extra: { "./castleListRead.js": { watchCastleList() {} } } })
    const commander = { ...require(path.join(repo, "plugins/commander.js")), ...require(path.join(repo, "castleLock.js")) }
    bot.xtHandler.emit("gcl", { C: kingdoms.map(KID => ({ KID, AI: castles.filter(([k]) => k == KID).map(([, id, type, x, y, name]) => ({ AI: [type, x, y, id, 0, 0, 0, 0, 0, 0, name] })) })) }, 0)
    const castleList = () => ({ C: kingdoms.map(KID => ({ KID, AI: castles.filter(([k]) => k == KID).map(([, AID]) => ({
        AID, ...(listed.openGateCount != null && { OGC: listed.openGateCount }), ...(listed.openGateSeconds != null && { OGT: listed.openGateSeconds }),
        gpa: {}, AC: Object.entries(stockOf.get(AID)).map(([wod, n]) => [Number(wod), n]),
        ...(listed.travelingUnits && { TU: Object.entries(listed.travelingUnits).map(([wod, n]) => [Number(wod), n]) }),
    })) })) })
    bot.xtHandler.emit("dcl", castleList(), 0)
    /** The game puts the player in `castle` and shows its barracks and hospital lists, as `jaa` carries them. */
    const join = ({ castle = 0, barracks = IDLE_BARRACKS, hospital = IDLE_HOSPITAL } = {}) => {
        const [KID, AID] = castles[castle]
        lists.set(castle, { barracks, hospital, at: Date.now() })
        bot.xtHandler.emit("jaa", { grc: { KID, AID }, ...(barracks && { spl0: barracks }), ...(hospital && { spl2: hospital }) }, 0)
    }
    /**
     * The game's reply to an order the bot gives in the castle the player is in, `bup` from the Recruit plugin or `hru`
     * from the Heal plugin, carrying the list after the order. The game holds that list from then on.
     */
    const order = (cmd, spl, castle = 0) => {
        const held = lists.get(castle) ?? {}
        lists.set(castle, { ...held, [spl.LID == 2 ? "hospital" : "barracks"]: spl, at: Date.now() })
        bot.xtHandler.emit(cmd, { spl, gcu: { C1: 0, C2: rubies } }, 0)
    }
    if (queues)
        castles.forEach((_, castle) => join({ castle }))
    bot.xtHandler.emit("gli", { C: commanders }, 0)
    const load = () => bot.events.emit("load")
    if (loaded)
        load()

    const battleReport = ({ id = 5000, castle = 0, owner = ME, age = 0, name } = {}) => {
        const [KID, , areaType, , , castleName] = castles[castle]
        bot.xtHandler.emit("sne", { MSG: [[id, 6, `${areaType}+0+3#${KID}+${owner}+${name ?? castleName}`, "", -1, age, 0, 0, 0]] }, 0)
    }
    /** An attack on `castle` (an index into castles) by `from`, landing `lands` seconds from now. */
    const attack = ({ id = 42, from = RAIDER, to = ME, castle = 0, lands = 600, type = 0, army } = {}) => {
        const [KID, cid, areaType, x, y, name] = castles[castle]
        bot.xtHandler.emit("gam", {
            O: owners,
            M: [{
                M: { MID: id, T: type, KID, OID: from, SID: from, TID: to, TT: lands, PT: 0, HBW: -1, TA: [areaType, x, y, cid, 0, 0, 0, 0, 0, 0, name], SA: [1, 0, 0, 77] },
                ...(army && { GA: army }),
            }],
        }, 0)
    }
    /**
     * One of our own marches with `soldiers` (wodID to amount), tied to `castle`: an attack out of it on a raider's castle,
     * or with `home` a march back into it, landing `lands` seconds from now. `UM` names its commander and advisor run.
     */
    const ownMarch = ({ id = 900, castle = 0, lands, home = false, soldiers = { [ARCHER]: 100 }, UM }) => {
        const [KID, cid, areaType, x, y, name] = castles[castle]
        const here = [areaType, x, y, cid, 0, 0, 0, 0, 0, 0, name], there = [1, 500, 500, 77]
        const army = Object.entries(soldiers).map(([wod, n]) => [Number(wod), n])
        bot.xtHandler.emit("gam", {
            O: owners,
            M: [home
                ? { M: { MID: id, T: 2, KID, OID: ME, SID: RAIDER, TID: ME, TT: lands, PT: 0, HBW: -1, TA: here, SA: there }, A: army, UM }
                : { M: { MID: id, T: 0, KID, OID: ME, SID: ME, TID: RAIDER, TT: lands, PT: 0, HBW: -1, TA: there, SA: here }, GA: { L: army, M: [], R: [], RW: [] } }],
        }, 0)
    }
    const sent = cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
    const sentAt = cmd => times.filter(([c]) => c == cmd).map(([, at]) => at)
    const keys = () => logs.map(([key]) => key)
    /** The player changes a setting on the page: the runner writes it into the bot's config and says so. */
    const set = (key, value) => {
        bot.botConfig.plugins.autoStation[key] = value
        bot.events.emit("configModified")
    }
    return { bot, attack, ownMarch, battleReport, join, order, lists, sent, sentAt, quiet, busySends, awayAtSends, set, reports, status: () => reports.at(-1), notices, logs, keys, commander, stationedAt, replies,
        castleList, listed, stock: stockOf, snapshots, plans, actions, memory: () => structuredClone(kept), load }
}

describe("the catalog entry", () => {
    const { mod } = loadModule("plugins/autoStation.js", { mainThread: true })
    const byKey = Object.fromEntries(mod.pluginOptions.filter(o => o.key).map(o => [o.key, o]))

    test("is accepted by the API, marks that it ends protection, and checks the commander list", () => {
        const entry = { key: "autoStation", force: false, hidden: false, options: mod.pluginOptions, checks: mod.checks, breaksPeace: mod.breaksPeace }
        expect(PluginCatalogEntry.safeParse(entry).error).toBeUndefined()
        expect(mod.breaksPeace).toBe(true)
        expect(mod.checks).toEqual([{ type: "commanders", option: "commanderWhiteList", vip: "vipCommanders" }])
        expect(byKey.vipCommanders).toMatchObject({ type: "Number", min: 0, max: 300, default: 0 })
    })

    test("leaves 60 seconds before the attack by default and never less than 20", () => {
        expect(byKey.stationLeadSeconds).toMatchObject({ type: "Number", default: 60, min: 20, unit: "seconds" })
    })

    test("keeps the gates shut unless the player picks a length, and caps what one opening may cost", () => {
        expect(byKey.stationGateFallback.default).toBe(0)
        expect(byKey.stationGateFallback.selection[0]).toBe("Off")
        expect(byKey.stationGateMaxRubies).toMatchObject({ default: 700, unit: "rubies" })
    })

    test("leaves dry run off by default", () => {
        expect(byKey.stationDryRun.default).toBe(false)
    })

    test("brings the troops home right after the battle report unless the player switches it off", () => {
        expect(byKey.stationRecallAfterReport).toMatchObject({ type: "Checkbox", default: true })
    })

    test("words the two outpost settings so where the troops may go and which outposts are protected can't be confused", () => {
        expect(en.stationAllowOutposts).toMatch(/alliance members' outposts/)
        expect(en.stationAllowOutposts).not.toMatch(/\byour\b|\bmy\b/i)
        expect(en.stationScopeOutposts).toMatch(/your outposts/)
        for (const key of ["stationAllowOutposts", "stationScopeOutposts", "stationFixedDestinations"])
            expect(en[`autoStation.${key}.help`], key).toEqual(expect.any(String))
    })
})

test("en.json words every option, column, log line and status the plugin uses", () => {
    const { mod } = loadModule("plugins/autoStation.js", { mainThread: true })
    const source = readFileSync(path.join(repo, "plugins/autoStation.js"), "utf8")
    const said = [...source.matchAll(/console\.\w+\("(\w+)"/g), ...source.matchAll(/reportStatus\("\w+", "(\w+)"/g), ...source.matchAll(/"(stationSetsLeftHome\w+)"/g)].map(([, key]) => key)
    expect(said.filter(key => key.startsWith("stationSetsLeftHome")).length, "a reason for each way troops stay home").toBeGreaterThanOrEqual(4)
    const options = mod.pluginOptions.flatMap(o => [o.key, ...(o.columns ?? []).map(c => c.key)])
    expect(said.length).toBeGreaterThan(20)
    for (const key of ["autoStation", "CASTLE_LOCKED", ...options, ...said])
        expect(en[key] ?? en[`${key}_other`], key).toEqual(expect.any(String))
})

describe("when a player attacks one of our castles", () => {
    test("the troops leave for the protected alliance castle at the landing time minus the lead, as the fixture `cds`", async () => {
        const { attack, sent } = autoStation()
        attack({ lands: 600 })

        await vi.advanceTimersByTimeAsync(539 * S)
        expect([...sent("ain"), ...sent("cds")]).toEqual([])

        await vi.advanceTimersByTimeAsync(1 * S)
        expect(sent("ain"), "it looks for a destination at landing minus 60 s").toEqual([{ AID: ALLIANCE }])
        await vi.advanceTimersByTimeAsync(0.1 * S)
        expect(sent("cds")).toEqual([stationFrames.station_cds.payload])
    })

    test("a castle in another kingdom than the one the player is in is joined first, so the game finds the target there", async () => {
        const SANDS = [[0, KEEP, 1, 100, 200, "Ada's Keep"], [1, 4001, 12, 300, 300, "Ada's Sands Keep"]]
        const DUNE = member(13, "Dune", 5 * 3600, [[1, 778, 320, 320, 12]])
        const { attack, join, sent, stationedAt, keys } = autoStation({ castles: SANDS, members: [DUNE] })
        join({ castle: 0 })
        attack({ castle: 1, lands: 600 })

        await vi.advanceTimersByTimeAsync(541 * S)
        expect(stationedAt).toEqual([[320, 320]])
        expect(sent("jca").at(-1)).toEqual({ CID: 4001, KID: 1 })
        expect(keys()).not.toContain("stationRefused")
    })

    test("when the game won't let the player into the castle, no station is sent and the log says the troops stay home", async () => {
        for (const jca of [21, "silent"]) {
            const { attack, sent, keys } = autoStation({ queues: false, replies: { jca } })
            attack({ lands: 600 })

            await vi.advanceTimersByTimeAsync(620 * S)
            expect(sent("jca").length, String(jca)).toBeGreaterThan(0)
            expect(sent("cds"), String(jca)).toEqual([])
            expect(keys(), String(jca)).toContain("stationNoJoin")
            vi.useRealTimers()
        }
    })

    test("a longer lead moves them out sooner", async () => {
        const { attack, sent } = autoStation({ options: { stationLeadSeconds: 120 } })
        attack({ lands: 600 })

        await vi.advanceTimersByTimeAsync(479 * S)
        expect(sent("ain")).toEqual([])
        await vi.advanceTimersByTimeAsync(1.1 * S)
        expect(sent("cds")).toHaveLength(1)
    })

    test("they never leave sooner than 5 seconds after the attack is seen", async () => {
        const { attack, sent } = autoStation()
        attack({ lands: 30 })

        await vi.advanceTimersByTimeAsync(4.9 * S)
        expect(sent("cds")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(sent("cds")).toHaveLength(1)
    })

    test("a second, earlier attack on the same castle brings the departure forward, and the castle moves out once", async () => {
        const { attack, sent } = autoStation()
        attack({ id: 1, lands: 900 })
        attack({ id: 2, lands: 600 })

        await vi.advanceTimersByTimeAsync(541 * S)
        expect(sent("cds")).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(sent("cds")).toHaveLength(1)
    })

    test("tells the owner once, with the attacker, the castle and when it lands", async () => {
        const { attack, notices } = autoStation()
        attack({ id: 1, lands: 600 })
        attack({ id: 2, lands: 700 })

        expect(notices).toEqual([{
            kind: "incoming_attack", key: `0:${KEEP}:1`,
            data: { attacker: "Raider", castle: "Ada's Keep", arrival: new Date(1_800_000_000_000 + 600 * S).toISOString() },
        }])
    })

    test("says where the troops went once the game confirms the station", async () => {
        const { attack, notices } = autoStation()
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)

        expect(notices.at(-1)).toMatchObject({ kind: "station_result", data: { castle: "Ada's Keep", outcome: "stationed", destination: `Ally (${ALLY_X}:${ALLY_Y})`, rubies: null } })
    })
})

describe("which attacks count", () => {
    test("an NPC attack, an attack on an alliance member and a support march move nothing", async () => {
        const { attack, sent, notices } = autoStation()
        attack({ id: 1, from: -801 })
        attack({ id: 2, to: 3 })
        attack({ id: 3, type: 1 })

        await vi.advanceTimersByTimeAsync(700 * S)
        expect([...sent("ain"), ...sent("cds"), ...sent("mos")]).toEqual([])
        expect(notices).toEqual([])
    })

    test("a visible army smaller than the minimum is ignored, and a large enough one is not", async () => {
        const small = autoStation({ options: { stationMinArmy: 500 } })
        small.attack({ army: { L: [[ARCHER, 100]], M: [], R: [], RW: [] } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(small.sent("cds")).toEqual([])

        const large = autoStation({ options: { stationMinArmy: 500 } })
        large.attack({ army: { L: [[ARCHER, 300]], M: [[PIKE, 300]], R: [], RW: [] } })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(large.sent("cds")).toHaveLength(1)
    })

    test("an army that turns out too small once it is visible calls the evacuation off", async () => {
        const { attack, sent, commander } = autoStation({ options: { stationMinArmy: 500 } })
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(520 * S)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(true)

        attack({ lands: 80, army: { L: [[ARCHER, 10]], M: [], R: [], RW: [] } })
        await vi.advanceTimersByTimeAsync(100 * S)
        expect(sent("cds")).toEqual([])
        expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
    })

    test("a castle kind switched off in the scope is not watched", async () => {
        const { attack, sent } = autoStation({ options: { stationScopeOutposts: false } })
        attack({ castle: 1 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(sent("cds")).toEqual([])
    })
})

describe("the destination", () => {
    const FAR = member(11, "Far", 10 * 3600, [[0, 601, 400, 400, 1]])
    const NEAR_UNPROTECTED = member(12, "Near", 0, [[0, 602, 101, 201, 1]])
    const NEAR_SHORT = member(13, "Short", 1800, [[0, 603, 102, 202, 1]])
    const NEAR_OUTPOST = member(14, "Post", 7200, [[0, 604, 103, 203, 4]])
    const OTHER_KINGDOM = member(15, "Abroad", 7200, [[2, 605, 100, 200, 12]])
    const MID = member(16, "Mid", 7200, [[0, 606, 200, 250, 12]])
    const members = [FAR, NEAR_UNPROTECTED, NEAR_SHORT, NEAR_OUTPOST, OTHER_KINGDOM, MID]

    const firstTarget = async options => {
        const run = autoStation({ members, options })
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        const [first] = run.sent("cds")
        return [first.TX, first.TY]
    }

    test("is the nearest castle in the same kingdom whose owner has enough protection left", async () => {
        expect(await firstTarget()).toEqual([200, 250])
    })

    test("an owner with exactly the minimum protection left counts, and a longer minimum leaves that castle out", async () => {
        const run = autoStation({ members: [...members, member(17, "Brief", 3600, [[0, 607, 101, 202, 1]])] })
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")[0]).toMatchObject({ TX: 101, TY: 202 })
        expect(await firstTarget({ stationMinProtectionHours: 3 })).toEqual([400, 400])
    })

    test("an alliance outpost counts only when outposts are allowed", async () => {
        expect(await firstTarget({ stationAllowOutposts: true })).toEqual([103, 203])
    })

    test("when the game refuses one castle, the next nearest is tried", async () => {
        const run = autoStation({ members, replies: { cds: p => p.TX == 200 ? 131 : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(551 * S)
        expect(run.sent("cds").map(p => [p.TX, p.TY])).toEqual([[200, 250], [400, 400]])
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: "Far (400:400)" })
    })

    test("a refused station starts no army, so the next castle is tried after a short pause, not a gap between armies, and the third try is in time", async () => {
        const run = autoStation({ members, options: { stationLeadSeconds: 20, stationAllowOutposts: true }, replies: { cds: p => p.TX == 400 ? 0 : 131 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(579 * S)
        run.bot.xtHandler.emit("crm", { A: { M: { D: 0 } } }, 0)
        await vi.advanceTimersByTimeAsync(21 * S)
        expect(run.sent("cds").map(p => [p.TX, p.TY])).toEqual([[103, 203], [200, 250], [400, 400]])
        const at = run.sentAt("cds")
        expect(at[0], "within 10 s of the carts, the last army that did start").toBeLessThanOrEqual(START + 589.2 * S)
        for (const ms of gaps(at))
            expect(ms, "a pause of 1.5 to 3 s before each new try").toBeLessThanOrEqual(3 * S + 100)
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: "Far (400:400)" })
    })

    test("fixed coordinates for the kingdom are used in order, the second as a backup", async () => {
        const fixed = [{ stationKingdom: 2, stationX: 9, stationY: 9 }, { stationKingdom: 0, stationX: 310, stationY: 402 }, { stationKingdom: 0, stationX: 320, stationY: 404 }]
        const map = [[0, 310, 402, 1, 3], [0, 320, 404, 1, 3]]
        const run = autoStation({ map, options: { stationDestination: 1, stationFixedDestinations: fixed }, replies: { cds: p => p.TX == 310 ? 131 : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(551 * S)
        expect(run.sent("cds").map(p => [p.TX, p.TY])).toEqual([[310, 402], [320, 404]])
        expect(run.sentAt("ain")).toHaveLength(1)
        expect(run.sentAt("ain")[0], "the alliance is read only after the first refusal").toBeGreaterThan(run.sentAt("cds")[0])
    })
})

describe("fixed destinations", () => {
    const FAR = member(11, "Far", 10 * 3600, [[0, 601, 400, 400, 1]])
    const fixed = (...spots) => ({ stationDestination: 1, stationFixedDestinations: spots.map(([x, y]) => ({ stationKingdom: 0, stationX: x, stationY: y })) })
    const targets = run => run.sent("cds").map(p => [p.TX, p.TY])
    const warned = run => run.logs.filter(([key]) => key.startsWith("stationFixed"))

    test("one on an empty tile is named in plain words when the bot starts, and the attack goes to the Auto choice instead, with a second commander to spare", async () => {
        const run = autoStation({ commanders: commanders(2), options: { ...fixed([938, 461]), commanderWhiteList: "1-50" } })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(1)
        expect(warned(run)).toEqual([["stationFixedNoCastle", "938:461"]])
        expect(run.status()).toMatchObject({ reasonKey: "statusStationFixedNoCastle", params: { at: "938:461", kingdom: 0 } })

        run.attack()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(targets(run)).toEqual([[ALLY_X, ALLY_Y]])
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: `Ally (${ALLY_X}:${ALLY_Y})` })
    })

    test("one on your own castle or outpost is named", async () => {
        const run = autoStation({ options: fixed([100, 200], [150, 250]), map: [[0, 100, 200, 1, ME], [0, 150, 250, 4, ME]] })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(warned(run)).toEqual([["stationFixedOwn", "100:200"], ["stationFixedOwn", "150:250"]])
        expect(run.status()).toMatchObject({ reasonKey: "statusStationFixedOwn", params: { at: "100:200" } })
    })

    test("one on the castle of a player outside the alliance is named", async () => {
        const run = autoStation({ options: fixed([300, 300]), map: [[0, 300, 300, 1, RAIDER]] })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(warned(run)).toEqual([["stationFixedNotAlliance", "300:300"]])
        expect(run.status()).toMatchObject({ reasonKey: "statusStationFixedNotAlliance", params: { at: "300:300" } })
    })

    test("an alliance member's castle passes the check and is used", async () => {
        const run = autoStation({ options: fixed([320, 404]), map: [[0, 320, 404, 1, 3]] })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(warned(run)).toEqual([])
        expect(run.status()).toMatchObject({ reasonKey: "statusStationWatching" })
        run.attack()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(targets(run)).toEqual([[320, 404]])
        expect(run.sent("ain")).toEqual([])
    })

    test("a map that doesn't answer names nothing and keeps the row", async () => {
        const run = autoStation({ options: fixed([330, 404]), replies: { gaa: "silent" } })
        await vi.advanceTimersByTimeAsync(60 * S)
        expect(run.sent("gaa")).toHaveLength(1)
        expect(warned(run)).toEqual([])
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(targets(run)).toEqual([[330, 404]])
    })

    test("when every fixed one is refused, the Auto choice takes the troops and never asks a refused castle again", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { ...fixed([ALLY_X, ALLY_Y], [320, 404]), commanderWhiteList: "1-50" },
            map: [[0, ALLY_X, ALLY_Y, 1, 3], [0, 320, 404, 1, 3]], replies: { cds: p => p.TX == 400 ? 0 : 131 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(targets(run)).toEqual([[ALLY_X, ALLY_Y], [320, 404], [400, 400]])
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: "Far (400:400)" })
    })

    test("when every fixed one is refused and there is no Auto choice, one plain line says so and nothing more is sent", async () => {
        const run = autoStation({ members: [], options: fixed([310, 402], [320, 404]), map: [[0, 310, 402, 1, 3], [0, 320, 404, 1, 3]], replies: { cds: () => 131 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404]])
        expect(run.logs.filter(([key]) => ["stationAllRefused", "stationNoDestination", "stationNoAlliance"].includes(key))).toEqual([["stationAllRefused", "Ada's Keep"]])
    })

    test("a castle full for one attack is asked again when troops leave again for a later attack on the same castle", async () => {
        const run = evacuation(11, { members: [], options: fixed([ALLY_X, ALLY_Y], [400, 400]),
            map: [[0, ALLY_X, ALLY_Y, 1, 3], [0, 400, 400, 1, 3]], replies: { cds: p => p.TX == ALLY_X ? 88 : 0 } })
        await vi.advanceTimersByTimeAsync(660.1 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        const firstAttack = run.sent("cds").length
        run.replies.cds = p => p.TX == 400 ? 88 : 0
        run.attack({ id: 43, lands: 400 })
        await vi.advanceTimersByTimeAsync(399 * S)
        expect(targets(run).slice(firstAttack)[0], "the castle that was full is tried first again").toEqual([ALLY_X, ALLY_Y])
        expect(soldiersHome(run), "no soldier stays home").toBe(0)
    })

    const rows3 = [[0, 310, 402, 1, 3], [0, 320, 404, 1, 3], [0, 330, 406, 1, 3]]
    const cdsTimes = run => run.sentAt("cds").map(at => (at - START) / S)

    test("with three fixed rows all refused, a fourth try goes to the Auto choice", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { ...fixed([310, 402], [320, 404], [330, 406]), commanderWhiteList: "1-50" }, map: rows3, replies: { cds: p => [310, 320, 330].includes(p.TX) ? 131 : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404], [330, 406], [ALLY_X, ALLY_Y]])
        expect(soldiersHome(run)).toBe(0)
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: `Ally (${ALLY_X}:${ALLY_Y})` })
    })

    for (const [refusal, code] of [["refuses", 131], ["is full", 88]])
        test(`a third row that would take the troops is asked before the Auto choice, which ${refusal}`, async () => {
            const run = autoStation({ members: [ALLY], options: fixed([310, 402], [320, 404], [330, 406]), map: rows3,
                replies: { cds: p => [310, 320].includes(p.TX) ? 131 : p.TX == ALLY_X ? code : 0 } })
            run.attack()
            await vi.advanceTimersByTimeAsync(700 * S)
            expect(targets(run)).toEqual([[310, 402], [320, 404], [330, 406]])
            expect(soldiersHome(run)).toBe(0)
        })

    test("a slow alliance read never holds back a fixed row", async () => {
        let asks = 0
        const run = autoStation({ members: [ALLY], options: { ...fixed([310, 402], [320, 404], [330, 406]), stationLeadSeconds: 20 }, map: rows3,
            replies: { cds: p => [310, 320].includes(p.TX) ? 131 : 0, ainAfter: () => asks++ == 0 ? 17 * S : 50 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404], [330, 406]])
        expect(cdsTimes(run)[2]).toBeLessThan(590)
        expect(soldiersHome(run)).toBe(0)
    })

    test("the Auto try goes once the rows are used up if the alliance read is in before the last moment", async () => {
        let asks = 0
        const run = autoStation({ commanders: commanders(2), members: [ALLY], options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50", stationLeadSeconds: 20 }, map: rows3,
            replies: { cds: p => [310, 320].includes(p.TX) ? 131 : 0, ainAfter: () => asks++ == 0 ? 10 * S : 50 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404], [ALLY_X, ALLY_Y]])
        expect(cdsTimes(run)[2]).toBeLessThanOrEqual(600 - 2)
        expect(soldiersHome(run)).toBe(0)
    })

    test("no Auto try goes after the last moment to try, when the alliance read comes too late", async () => {
        let asks = 0
        const run = autoStation({ commanders: commanders(2), members: [ALLY], options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50", stationLeadSeconds: 20 }, map: rows3,
            replies: { cds: p => [310, 320].includes(p.TX) ? 131 : 0, ainAfter: () => asks++ == 0 ? 30 * S : 50 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404]])
        expect(run.keys()).toContain("stationAllRefused")
        expect(soldiersHome(run)).toBe(500)
    })

    test("a row that takes the troops gets no command after it, and the first row taking them reads no alliance", async () => {
        const first = autoStation({ members: [ALLY], options: fixed([310, 402], [320, 404], [330, 406]), map: rows3 })
        first.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(first)).toEqual([[310, 402]])
        expect(first.sent("ain")).toEqual([])

        const second = autoStation({ members: [ALLY], options: fixed([310, 402], [320, 404], [330, 406]), map: rows3, replies: { cds: p => p.TX == 310 ? 131 : 0 } })
        second.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(second)).toEqual([[310, 402], [320, 404]])
        expect(soldiersHome(second)).toBe(0)
    })

    test("the Auto try asks no castle a row already asked, and none when Auto names only those", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY], options: { ...fixed([ALLY_X, ALLY_Y], [320, 404], [330, 406]), commanderWhiteList: "1-50" }, map: [...rows3, [0, ALLY_X, ALLY_Y, 1, 3]], replies: { cds: () => 131 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[ALLY_X, ALLY_Y], [320, 404], [330, 406]])
        expect(run.keys()).toContain("stationAllRefused")
    })

    test("with three fixed rows and no Auto choice, the third try goes to the third row", async () => {
        const run = autoStation({ members: [], options: fixed([310, 402], [320, 404], [330, 406]),
            map: [[0, 310, 402, 1, 3], [0, 320, 404, 1, 3], [0, 330, 406, 1, 3]], replies: { cds: p => p.TX == 330 ? 0 : 131 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404], [330, 406]])
        expect(soldiersHome(run)).toBe(0)
    })

    test("before the alliance is known no row is outside it, and the rows are checked again once the game names it", async () => {
        const run = autoStation({ alliance: NaN, members: [], options: fixed([320, 404], [300, 300]), map: [[0, 320, 404, 1, 3], [0, 300, 300, 1, RAIDER]] })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(2)
        expect(warned(run)).toEqual([])
        run.bot.playerInfo.alliance.id = ALLIANCE
        run.bot.xtHandler.emit("gal", { AID: ALLIANCE }, 0)
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(4)
        expect(warned(run)).toEqual([["stationFixedNotAlliance", "300:300"]])
        run.attack()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(targets(run)).toEqual([[320, 404]])
    })

    test("each row is read once when the rows change, and other settings read nothing", async () => {
        const run = autoStation({ options: fixed([310, 402], [320, 404], [330, 406]) })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(3)
        for (let i = 0; i < 10; i++)
            run.set("stationLeadSeconds", 60 + i)
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(3)
        run.set("stationFixedDestinations", fixed([311, 402], [320, 404], [330, 406]).stationFixedDestinations)
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toHaveLength(6)
    })

    test("Auto mode reads no map", async () => {
        const run = autoStation({ options: { stationFixedDestinations: fixed([310, 402]).stationFixedDestinations } })
        await vi.advanceTimersByTimeAsync(1 * S)
        expect(run.sent("gaa")).toEqual([])
    })

    test("a refused station logs only its plain line and stays on the Problems list: the connection logs no refusal of a `cds` but still reports it", async () => {
        const run = autoStation({ replies: { cds: () => 6 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.logs).toContainEqual(["stationRefused", `Ally (${ALLY_X}:${ALLY_Y})`, " ", "INVALID_POSITION"])
        const waits = run.quiet.filter(([key]) => key == "cds")
        expect(waits.length).toBeGreaterThan(0)
        for (const [, errors, keepOnProblems] of waits) {
            expect(errors).toEqual(expect.arrayContaining(["INVALID_POSITION", "TOO_MUCH_UNITS", "LORD_IS_USED", "TIMED_OUT"]))
            expect(keepOnProblems).toBe(true)
        }
    })

    for (const [lords, lead] of [[4, 60], [10, 20]])
        test(`the Auto try is one command: a commander the game calls busy there ends it (${lords} commanders, lead ${lead} s)`, async () => {
            const run = autoStation({ commanders: commanders(lords), members: [ALLY], map: rows3,
                options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50", stationLeadSeconds: lead }, replies: { cds: p => p.TX == ALLY_X ? 256 : 131 } })
            run.attack()
            await vi.advanceTimersByTimeAsync(700 * S)
            expect(targets(run)).toEqual([[310, 402], [320, 404], [ALLY_X, ALLY_Y]])
            expect(run.keys()).toContain("stationAllRefused")
            expect(soldiersHome(run)).toBe(500)
        })

    /** Two castles under attack and one commander: the Keep's rows refuse, the Outpost lands `gap` seconds after it. */
    const twoCastles = async ({ gap, ainAfter, auto }) => {
        let asks = 0
        const run = autoStation({ members: [ALLY], options: fixed([310, 402], [320, 404]), map: rows3,
            replies: { cds: p => p.SID == KEEP ? (p.TX == ALLY_X ? auto : 131) : 0, ainAfter: () => asks++ == 0 ? ainAfter * S : 50 } })
        await vi.advanceTimersByTimeAsync(1 * S)
        run.attack({ id: 42, castle: 0, lands: 600 })
        run.attack({ id: 43, castle: 1, lands: 600 + gap })
        await vi.advanceTimersByTimeAsync(700 * S)
        return run
    }
    const fromKeep = run => run.sent("cds").filter(p => p.SID == KEEP).map(p => [p.TX, p.TY])

    for (const ainAfter of [10, 20, 40])
        for (const gap of [0.5, 3, 8])
            test(`a castle waiting ${ainAfter} s for the alliance read holds no commander, so a castle landing ${gap} s later gets the only one`, async () => {
                const run = await twoCastles({ gap, ainAfter, auto: 131 })
                expect(run.keys()).not.toContain("stationNoCommander")
                expect(soldiersHome(run, OUTPOST)).toBe(0)
                expect(soldiersHome(run)).toBe(500)
            })

    for (const gap of [0.5, 3, 8])
        test(`the Auto try never takes the commander a castle landing ${gap} s later still needs`, async () => {
            const run = await twoCastles({ gap, ainAfter: 0.05, auto: 0 })
            expect(fromKeep(run)).toEqual([[310, 402], [320, 404]])
            expect(soldiersHome(run, OUTPOST)).toBe(0)
            expect(soldiersHome(run)).toBe(500)
        })

    test("with a commander to spare the Auto try still goes while another castle is under attack", async () => {
        let asks = 0
        const run = autoStation({ commanders: commanders(3), members: [ALLY], options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" }, map: rows3,
            replies: { cds: p => p.SID == KEEP && p.TX != ALLY_X ? 131 : 0, ainAfter: () => asks++ == 0 ? 10 * S : 50 } })
        await vi.advanceTimersByTimeAsync(1 * S)
        run.attack({ id: 42, castle: 0, lands: 600 })
        run.attack({ id: 43, castle: 1, lands: 603 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(fromKeep(run)).toEqual([[310, 402], [320, 404], [ALLY_X, ALLY_Y]])
        expect(soldiersHome(run)).toBe(0)
        expect(soldiersHome(run, OUTPOST)).toBe(0)
    })

    /** The soldiers each castle (an index into `list`) holds the moment its attack lands, for attacks made with `hit`. */
    const landings = (run, list) => {
        const seen = {}
        const hit = ({ id, castle, lands }) => {
            run.attack({ id, castle, lands })
            setTimeout(() => seen[list[castle][5]] = soldiersHome(run, list[castle][1]), lands * S + 100)
        }
        return { seen, hit }
    }
    const lateRead = () => Date.now() > START + 100 * S ? 20 * S : 50

    for (const [lords, home] of [[1, { "Hold 1": 500, "Hold 2": 0 }], [2, { "Hold 1": 0, "Hold 2": 0 }], [3, { "Hold 1": 0, "Hold 2": 0 }]])
        for (const at of [565, 620])
            test(`the Auto try never takes the last commander, so a castle attacked at ${at} s, after the try, still gets one (${lords} commanders)`, async () => {
                const list = HOLDS.slice(0, 2)
                const [, hold1] = list[0]
                const run = autoStation({ castles: list, commanders: commanders(lords), members: [ALLY], map: rows3,
                    options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" },
                    replies: { cds: p => p.SID == hold1 && p.TX != ALLY_X ? 131 : 0, ainAfter: lateRead } })
                const { seen, hit } = landings(run, list)
                await vi.advanceTimersByTimeAsync(1 * S)
                hit({ id: 42, castle: 0, lands: 600 })
                await vi.advanceTimersByTimeAsync((at - 1) * S)
                hit({ id: 43, castle: 1, lands: 60 })
                await vi.advanceTimersByTimeAsync(1200 * S)
                expect(seen).toEqual(home)
                expect(run.sent("cds").filter(p => p.SID == hold1).some(p => p.TX == ALLY_X), "Hold 1's Auto try").toBe(lords > 1)
            })

    const ICE = [[0, KEEP, 1, 100, 200, "Ada's Keep"], [2, 4001, 12, 50, 50, "Ada's Ice Keep"]]
    const ICY = member(12, "Icy", 5 * 3600, [[2, 777, 60, 60, 12]])
    for (const [lords, home] of [[1, { "Ada's Ice Keep": 500, "Ada's Keep": 0 }], [2, { "Ada's Ice Keep": 500, "Ada's Keep": 0 }], [3, { "Ada's Ice Keep": 0, "Ada's Keep": 0 }]])
        for (const gap of [5, 60])
            test(`a kingdom with no row uses the Auto choice only while one more commander stays after its own and the one a castle with a row landing ${gap} s later needs (${lords} commanders)`, async () => {
                const run = autoStation({ castles: ICE, commanders: commanders(lords), members: [ALLY, ICY], map: rows3,
                    options: { ...fixed([310, 402]), commanderWhiteList: "1-50" } })
                const { seen, hit } = landings(run, ICE)
                await vi.advanceTimersByTimeAsync(1 * S)
                hit({ id: 42, castle: 1, lands: 600 })
                hit({ id: 43, castle: 0, lands: 600 + gap })
                await vi.advanceTimersByTimeAsync(1300 * S)
                expect(seen).toEqual(home)
                expect(run.sent("cds").filter(p => p.SID == 4001).map(p => [p.TX, p.TY])).toEqual(lords > 2 ? [[60, 60]] : [])
            })

    /** One castle, its rows refused, the Auto choice accepting, and two commanders, which `setup` may take from Auto Station. */
    const autoTryWith = async (setup, options = {}) => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY], map: rows3, options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50", ...options },
            replies: { cds: p => p.TX == ALLY_X ? 0 : 131 } })
        await setup(run)
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        return run
    }
    const outgoing = (run, lordID) => run.commander.movementEvents.emit("outgoing", { lord: { lordID }, owner: { ownerID: ME }, targetOwner: { ownerID: -1 } })

    test("a commander an attack holds and has not sent does not count as the second, as the attack may send it first", async () => {
        const run = await autoTryWith(async run => await run.commander.waitForCommanderAvailable("2"))
        expect(targets(run)).toEqual([[310, 402], [320, 404]])
        expect(soldiersHome(run)).toBe(500)
    })

    test("a commander out on a march does not count as the second", async () => {
        const run = await autoTryWith(async run => {
            await run.commander.waitForCommanderAvailable("2")
            outgoing(run, 2)
        })
        expect(targets(run)).toEqual([[310, 402], [320, 404]])
        expect(soldiersHome(run)).toBe(500)
    })

    test("a second commander over the limit on commanders away does not count", async () => {
        const run = await autoTryWith(async () => {}, { stationMaxCommanders: 1 })
        expect(targets(run)).toEqual([[310, 402], [320, 404]])
        expect(soldiersHome(run)).toBe(500)
    })

    test("with one commander, a kingdom whose only row can't take troops sends nothing and says no castle can take them", async () => {
        const run = autoStation({ options: fixed([938, 461]) })
        await vi.advanceTimersByTimeAsync(1 * S)
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds")).toEqual([])
        expect(run.keys()).toContain("stationNoDestination")
    })

    /** Castles holding 15 troop types each, so each makes two armies, with `lords` commanders. */
    const twoArmies = (castles, lords, rest) => autoStation({ castles, unitList: manyUnits(15), inventory: stock(15), commanders: commanders(lords), ...rest })
    /** The castle `castleId` holds only 10 of the 15 troop types from now on, so it makes one army. */
    const oneArmy = (run, castleId) => {
        manyUnits(15).slice(10).forEach(({ wodID }) => delete run.stock.get(castleId)[wodID])
        run.bot.xtHandler.emit("dcl", run.castleList(), 0)
    }

    test("a later army of a kingdom with no row never takes the last commander, so a castle attacked after it still gets one", async () => {
        const run = twoArmies(ICE, 2, { members: [ALLY, ICY], map: rows3, options: { ...fixed([310, 402]), commanderWhiteList: "1-50" } })
        oneArmy(run, KEEP)
        const { seen, hit } = landings(run, ICE)
        await vi.advanceTimersByTimeAsync(1 * S)
        hit({ id: 42, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(559 * S)
        hit({ id: 43, castle: 0, lands: 100 })
        await vi.advanceTimersByTimeAsync(1600 * S)
        expect(seen).toEqual({ "Ada's Ice Keep": 500, "Ada's Keep": 0 })
        expect(run.sent("cds").filter(p => p.SID == 4001)).toHaveLength(1)
    })

    for (const [lords, home] of [[2, { "Ada's Ice Keep": 1500, "Ada's Keep": 0 }], [3, { "Ada's Ice Keep": 500, "Ada's Keep": 0 }], [4, { "Ada's Ice Keep": 0, "Ada's Keep": 0 }]])
        for (const [at, lands] of [[535, 150], [560, 100]])
            test(`a kingdom with no row uses the Auto choice only while it leaves enough commanders for the biggest other castle, so a castle of two armies attacked at ${at} s still gets both (${lords} commanders)`, async () => {
                // With 4 commanders the Ice Keep's second army must leave before the Keep is attacked at 535 s: a gap drawn later leaves it home.
                seeded(1)
                const run = twoArmies(ICE, lords, { members: [ALLY, ICY], map: rows3, options: { ...fixed([310, 402]), commanderWhiteList: "1-50" } })
                const { seen, hit } = landings(run, ICE)
                await vi.advanceTimersByTimeAsync(1 * S)
                hit({ id: 42, castle: 1, lands: 600 })
                await vi.advanceTimersByTimeAsync((at - 1) * S)
                hit({ id: 43, castle: 0, lands })
                await vi.advanceTimersByTimeAsync(1600 * S)
                expect(seen).toEqual(home)
            })

    test("a commander an attack holds unsent is not left for the other castles, as the attack may send it before their troops leave", async () => {
        const run = autoStation({ castles: ICE, commanders: commanders(2), members: [ALLY, ICY], map: rows3,
            options: { ...fixed([310, 402]), commanderWhiteList: "1-50" } })
        const { seen, hit } = landings(run, ICE)
        await vi.advanceTimersByTimeAsync(0.5 * S)
        const plugin = await run.commander.waitForCommanderAvailable("1-50")
        await vi.advanceTimersByTimeAsync(0.5 * S)
        hit({ id: 42, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(564 * S)
        hit({ id: 43, castle: 0, lands: 150 })
        await vi.advanceTimersByTimeAsync(5 * S)
        expect(run.commander.commitSend(plugin.lordID), "the attack sends its commander").toBe(true)
        await vi.advanceTimersByTimeAsync(1600 * S)
        expect(seen).toEqual({ "Ada's Ice Keep": 500, "Ada's Keep": 0 })
        expect(run.sent("cds").filter(p => p.SID == 4001)).toEqual([])
    })

    test("a later army that follows the Auto try never takes the last commander, so a castle attacked after it still gets one", async () => {
        const list = HOLDS.slice(0, 2)
        const [, hold1] = list[0]
        const run = twoArmies(list, 2, { members: [ALLY], map: rows3, options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" },
            replies: { cds: p => p.SID == hold1 && p.TX != ALLY_X ? 131 : 0 } })
        oneArmy(run, list[1][1])
        const { seen, hit } = landings(run, list)
        await vi.advanceTimersByTimeAsync(1 * S)
        hit({ id: 42, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(559 * S)
        hit({ id: 43, castle: 1, lands: 100 })
        await vi.advanceTimersByTimeAsync(1600 * S)
        expect(seen).toEqual({ "Hold 1": 500, "Hold 2": 0 })
        expect(run.sent("cds").filter(p => p.SID == hold1 && p.TX == ALLY_X)).toHaveLength(1)
    })

    for (const [twist, lands] of [["after", 100], ["before", 70]])
        test(`a commander held for another castle under attack is no spare, so a third castle attacked ${twist} that one's landing still gets the last one`, async () => {
            const list = HOLDS.slice(0, 3)
            const [, hold1] = list[0]
            const run = autoStation({ castles: list, commanders: commanders(2), members: [ALLY], map: rows3,
                options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" },
                replies: { cds: p => p.SID == hold1 && p.TX != ALLY_X ? 131 : 0 } })
            const { seen, hit } = landings(run, list)
            await vi.advanceTimersByTimeAsync(1 * S)
            hit({ id: 42, castle: 0, lands: 600 })
            hit({ id: 43, castle: 1, lands: 640 })
            await vi.advanceTimersByTimeAsync(545 * S)
            hit({ id: 44, castle: 2, lands })
            await vi.advanceTimersByTimeAsync(1600 * S)
            expect(seen).toEqual({ "Hold 1": 500, "Hold 2": 0, "Hold 3": 0 })
            expect(run.sent("cds").filter(p => p.SID == hold1).map(p => p.TX)).toEqual([310, 320])
        })

    test("the Auto try leaves one commander for each other castle under attack that has none yet, not only for the biggest", async () => {
        const list = HOLDS.slice(0, 3)
        const [, hold1] = list[0]
        // The game never answers a recall, so a commander the try sends is not home before the other attacks land.
        const run = autoStation({ castles: list, commanders: commanders(2), members: [ALLY], map: rows3,
            options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" },
            replies: { cds: p => p.SID == hold1 && p.TX != ALLY_X ? 131 : 0, mcm: "silent" } })
        const { seen, hit } = landings(run, list)
        await vi.advanceTimersByTimeAsync(1 * S)
        hit({ id: 42, castle: 0, lands: 600 })
        // They claim a commander 5 minutes before they leave, after the Auto try.
        hit({ id: 43, castle: 1, lands: 1000 })
        hit({ id: 44, castle: 2, lands: 1000 })
        await vi.advanceTimersByTimeAsync(1600 * S)
        expect(seen).toEqual({ "Hold 1": 500, "Hold 2": 0, "Hold 3": 0 })
        expect(run.sent("cds").filter(p => p.SID == hold1).map(p => p.TX)).toEqual([310, 320])
    })

    test("a kingdom with no row looks again after the alliance read, so a commander an attack sent meanwhile is not the spare", async () => {
        const run = autoStation({ castles: ICE, commanders: commanders(2), members: [ALLY, ICY], map: rows3,
            options: { ...fixed([310, 402]), commanderWhiteList: "1-50" }, replies: { ainAfter: lateRead } })
        await vi.advanceTimersByTimeAsync(1 * S)
        run.attack({ id: 42, castle: 1, lands: 600 })
        const reads = () => run.sentAt("ain").filter(at => at > START + 100 * S).length
        while (reads() == 0)
            await vi.advanceTimersByTimeAsync(1 * S)
        const plugin = await run.commander.waitForCommanderAvailable("1-50")
        expect(run.commander.freeCommanderCount("1-50"), "the castle holds the other one").toBe(0)
        outgoing(run, plugin.lordID)
        await vi.advanceTimersByTimeAsync(30 * S)
        expect(run.commander.freeCommanderCount("1-50"), "the castle's commander is free again").toBe(1)
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds").filter(p => p.SID == 4001)).toEqual([])
        expect(soldiersHome(run, 4001)).toBe(500)
    })

    test("a later army whose commander the game refuses at the Auto choice tries one other commander there", async () => {
        let autoSends = 0
        // Five commanders: the other castles make two armies each, so the retry leaves those two free.
        const run = twoArmies(CASTLES, 5, { members: [ALLY], map: rows3, options: { ...fixed([310, 402], [320, 404]), commanderWhiteList: "1-50" },
            replies: { cds: p => p.TX != ALLY_X ? 131 : autoSends++ == 1 ? 256 : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(targets(run)).toEqual([[310, 402], [320, 404], [ALLY_X, ALLY_Y], [ALLY_X, ALLY_Y], [ALLY_X, ALLY_Y]])
        expect(new Set(run.sent("cds").slice(2).map(p => p.LID)).size).toBe(3)
        expect(soldiersHome(run)).toBe(0)
    })
})

describe("what leaves", () => {
    const army = async options => {
        const run = autoStation({ options })
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        return run.sent("cds")[0].A
    }

    test("every soldier but no tools by default", async () => {
        expect(await army()).toEqual([[ARCHER, 200], [PIKE, 300]])
    })

    test("the reserve for this castle stays home, and another castle's reserve doesn't count", async () => {
        const stationReserve = [
            { castle: { kingdom: 0, id: KEEP }, troop: PIKE, stationKeep: 100 },
            { castle: { kingdom: 0, id: KEEP }, troop: ARCHER, stationKeep: 500 },
            { castle: { kingdom: 0, id: 2001 }, troop: PIKE, stationKeep: 300 },
        ]
        expect(await army({ stationReserve })).toEqual([[PIKE, 200]])
    })

    test("attack troops only leaves the defenders home", async () => {
        expect(await army({ stationTroops: 1 })).toEqual([[ARCHER, 200]])
    })

    test("with no free commander nothing is stationed", async () => {
        const run = autoStation({ commanders: [] })
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")).toEqual([])
        expect(run.notices.at(-1).data.outcome).toBe("unprotected")
        expect(run.keys()).toContain("stationNoCommander")
    })

    test("two castles moving out at once each keep their own station and recall it", async () => {
        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }]
        const run = autoStation({ commanders })
        run.attack({ id: 1, castle: 0 })
        run.attack({ id: 2, castle: 1 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds").map(p => [p.SID, p.LID])).toEqual([[KEEP, 1], [2001, 2]])
        expect(run.sent("mcm").map(p => p.MID).sort()).toEqual([STATIONED_MID, STATIONED_MID + 1])
    })

    test("only whitelisted commanders go, and no more at once than the limit", async () => {
        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }, { ID: 3, VIS: 2 }]
        const run = autoStation({ commanders, options: { commanderWhiteList: "2-3", stationMaxCommanders: 1 } })
        run.attack({ id: 1, castle: 0 })
        run.attack({ id: 2, castle: 1 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([2])
        expect(run.notices.filter(n => n.kind == "station_result").map(n => n.data.outcome).sort()).toEqual(["stationed", "unprotected"])
    })
})

const manyUnits = count => Array.from({ length: count }, (_, i) => ({ wodID: 700 + i, role: "melee", fightType: "0", meleeAttack: "15", rangeAttack: "0", meleeDefence: "5", rangeDefence: "5" }))
const stock = count => Object.fromEntries(manyUnits(count).map(({ wodID }) => [wodID, 100]))
const commanders = count => Array.from({ length: count }, (_, i) => ({ ID: i + 1, VIS: i }))
const types = frame => frame.A.map(([wodID]) => wodID)
const gaps = times => times.slice(1).map((at, i) => at - times[i])
const START = 1_800_000_000_000
/** Every castle holds `count` troop types, so each makes one army per 10 of them. */
const castlesWith = (count, { options, lords = 3, ...rest } = {}) =>
    autoStation({ unitList: manyUnits(count), inventory: stock(count), commanders: commanders(lords), options: { commanderWhiteList: "1-50", ...options }, ...rest })
const evacuation = (count, { lands = 600, ...rest } = {}) => {
    const run = castlesWith(count, rest)
    run.attack({ lands })
    return run
}
const seeded = seed => vi.spyOn(Math, "random").mockImplementation(() => (seed = (seed * 16807) % 2147483647) / 2147483647)
/** The soldiers in a castle's list as the stand-in game holds it: every unit but the ram. */
const soldiersHome = (run, castle = KEEP) => Object.entries(run.stock.get(castle)).reduce((total, [wodID, n]) => Number(wodID) == RAM ? total : total + n, 0)
const leftHome = run => run.logs.filter(([key]) => key.startsWith("stationSetsLeftHome")).map(([key, castle, , count]) => [key, castle, count])
const results = run => Object.fromEntries(run.notices.filter(n => n.kind == "station_result").map(n => [n.data.castle, n.data]))
/** The `cds` commands as [seconds since the start, source castle, commander]. */
const stations = run => run.sent("cds").map((p, i) => [(run.sentAt("cds")[i] - START) / S, p.SID, p.LID])
const OUTPOST = 2001
/** Six castles in one kingdom, for attacks on many at once. */
const HOLDS = Array.from({ length: 6 }, (_, i) => [0, 5001 + i, 4, 110 + i, 210 + i, `Hold ${i + 1}`])
const FAR = member(11, "Far", 10 * 3600, [[0, 601, 400, 400, 1]])

describe("sets of troops", () => {

    test("25 troop types leave in three armies of at most 10, every type once, each with its own commander", async () => {
        const run = evacuation(25)
        await vi.advanceTimersByTimeAsync(700 * S)
        const frames = run.sent("cds")
        expect(frames.map(frame => frame.A.length)).toEqual([10, 10, 5])
        expect(frames.flatMap(types).sort()).toEqual(manyUnits(25).map(u => u.wodID).sort())
        expect(frames.every(frame => frame.A.every(([, amount]) => amount == 100))).toBe(true)
        expect(new Set(frames.map(frame => frame.LID)).size).toBe(3)
        expect(new Set(frames.map(frame => `${frame.TX}:${frame.TY}`)).size, "all to one castle").toBe(1)
    })

    test("exactly 10 troop types are one army, sent at the usual time", async () => {
        const run = evacuation(10)
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(leftHome(run)).toEqual([])
    })

    test("11 troop types are two armies", async () => {
        const run = evacuation(11)
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds").map(frame => frame.A.length)).toEqual([10, 1])
    })

    test("the armies leave 30 to 60 seconds apart, whatever the delays are", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = evacuation(25)
            await vi.advanceTimersByTimeAsync(700 * S)
            const gap = gaps(run.sentAt("cds"))
            expect(gap, `seed ${seed}`).toHaveLength(2)
            for (const ms of gap) {
                expect(ms).toBeGreaterThanOrEqual(30 * S)
                expect(ms).toBeLessThanOrEqual(60 * S + 100)
            }
            vi.restoreAllMocks()
        }
    })

    test("the first army leaves a full 60 seconds earlier for each further one, so the last is on time", async () => {
        const run = evacuation(25, { lands: 600 })
        await vi.advanceTimersByTimeAsync(419 * S)
        expect(run.sent("ain"), "landing minus the 60 s lead minus 2 gaps of 60 s").toEqual([])
        await vi.advanceTimersByTimeAsync(1.1 * S)
        expect(run.sent("cds")).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("cds")).toHaveLength(3)
        expect(Math.max(...run.sentAt("cds"))).toBeLessThanOrEqual(START + 540 * S + 100)
    })

    test("an attack too close for every set sends the sets that fit and leaves the rest home, and the log says so", async () => {
        const run = evacuation(35, { lands: 70, lords: 4 })
        await vi.advanceTimersByTimeAsync(130 * S)
        const at = run.sentAt("cds")
        expect(at.length).toBeGreaterThanOrEqual(1)
        expect(at.length).toBeLessThan(4)
        expect(Math.max(...at)).toBeLessThanOrEqual(START + 68 * S)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeTooLate", "Ada's Keep", 4 - at.length]])
    })

    test("two castles each keep their own spacing, and one castle's wait never holds up the other's first army", async () => {
        const run = autoStation({ unitList: manyUnits(15), inventory: stock(15), commanders: commanders(4), options: { commanderWhiteList: "1-50" } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        const at = run.sentAt("cds")
        const castle = id => run.sent("cds").flatMap(({ SID }, i) => SID == id ? [at[i]] : [])
        expect(at).toHaveLength(4)
        expect(Math.max(castle(KEEP)[0], castle(2001)[0]), "the second castle's first army waits 5 to 10 s for its turn").toBeLessThanOrEqual(START + 491 * S)
        for (const times of [castle(KEEP), castle(2001)]) {
            expect(times).toHaveLength(2)
            expect(gaps(times)[0]).toBeGreaterThanOrEqual(30 * S)
            expect(gaps(times)[0]).toBeLessThanOrEqual(60 * S + 100)
        }
    })

    test("a refused army is retried once, after a gap, and the run stays paced", async () => {
        let calls = 0
        const run = evacuation(25, { replies: { cds: () => ++calls == 2 ? 114 : 0 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds").map(frame => frame.A.length)).toEqual([10, 10, 10, 5])
        expect(run.keys()).toContain("stationRefused")
        for (const ms of gaps(run.sentAt("cds")))
            expect(ms).toBeGreaterThanOrEqual(30 * S)
    })

    test("an army refused twice stops the run, so the game is never sent more commands it refuses", async () => {
        let calls = 0
        const run = evacuation(25, { replies: { cds: () => ++calls > 1 ? 114 : 0 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds")).toHaveLength(3)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeRefused", "Ada's Keep", 2]])
    })

    test("an attack called off while the sets go out stops the next one and recalls those already away", async () => {
        const run = evacuation(25, { lands: 600 })
        await vi.advanceTimersByTimeAsync(421 * S)
        expect(run.sent("cds")).toHaveLength(1)
        run.bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(run.sent("mcm").map(p => p.MID)).toEqual([STATIONED_MID])
    })

    test("the troops kept home stay out of every army", async () => {
        const stationReserve = [{ castle: { kingdom: 0, id: KEEP }, troop: 705, stationKeep: 100 }, { castle: { kingdom: 0, id: KEEP }, troop: 712, stationKeep: 40 }]
        const run = evacuation(25, { options: { stationReserve } })
        await vi.advanceTimersByTimeAsync(700 * S)
        const all = run.sent("cds").flatMap(frame => frame.A)
        expect(all.find(([wodID]) => wodID == 705)).toBeUndefined()
        expect(all.find(([wodID]) => wodID == 712)).toEqual([712, 60])
        expect(run.sent("cds").map(frame => frame.A.length)).toEqual([10, 10, 4])
    })

    test("a dry run lists every army and sends none", async () => {
        const run = evacuation(25, { options: { stationDryRun: true } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds")).toEqual([])
        expect(run.logs.filter(([key]) => key == "dryRunCds").map(([, json]) => JSON.parse(json).A.length)).toEqual([10, 10, 5])
    })

    test("every army gets its own recall, on its own march", async () => {
        const run = evacuation(25)
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("mcm").map(p => p.MID).sort()).toEqual([STATIONED_MID, STATIONED_MID + 1, STATIONED_MID + 2])
    })

    test("with one commander only the first army leaves, and the log says the other two stay", async () => {
        const run = evacuation(25, { lords: 1 })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeNoCommander", "Ada's Keep", 2]])
    })

    test("a station the game never answers stops the run, so no army is sent twice", async () => {
        const run = evacuation(25, { replies: { cds: () => "silent" } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(run.keys()).toContain("stationTimedOut")
    })

    test("an earlier attack seen while the armies go out stops the armies that would leave after it lands", async () => {
        const run = evacuation(25, { lands: 600 })
        await vi.advanceTimersByTimeAsync(425 * S)
        expect(run.sent("cds")).toHaveLength(1)
        run.attack({ id: 43, lands: 20 })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(stations(run).filter(([at]) => at > 443), "armies sent later than 2 s before the second attack lands at 445 s").toEqual([])
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeTooLate", "Ada's Keep", 2]])
    })

    test("a later army waits for a commander to come home until 2 seconds before the attack lands", async () => {
        const run = castlesWith(25, { lords: 2 })
        await run.commander.waitForCommanderAvailable("2")
        run.commander.movementEvents.emit("outgoing", { lord: { lordID: 2 }, owner: { ownerID: ME }, targetOwner: { ownerID: -1 } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(500 * S)
        expect(stations(run).map(([, , commander]) => commander)).toEqual([1])
        run.commander.movementEvents.emit("return", { lord: { lordID: 2 }, owner: { ownerID: ME }, targetOwner: { ownerID: ME } })
        await vi.advanceTimersByTimeAsync(11 * S)
        expect(stations(run).map(([, , commander]) => commander), "the second army leaves as soon as its commander is home").toEqual([1, 2])
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("cds")).toHaveLength(2)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeNoCommander", "Ada's Keep", 1]])
    })

    test("when the alliance castle is full, the next armies go to the next castle and the full one is not asked again", async () => {
        let asked = 0
        const run = evacuation(25, { members: [ALLY, FAR], replies: { cds: p => p.TX == ALLY_X && ++asked > 1 ? 88 : 0 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds").map(p => p.TX)).toEqual([ALLY_X, ALLY_X, 400, 400])
        expect(run.sent("cds").map(frame => frame.A.length)).toEqual([10, 10, 10, 5])
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed" })
    })

    test("when the only alliance castle is full, nothing more is sent to it", async () => {
        let asked = 0
        const run = evacuation(25, { replies: { cds: () => ++asked > 1 ? 88 : 0 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds")).toHaveLength(2)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeRefused", "Ada's Keep", 2]])
    })

    test("troops that only partly got out are reported as such, with the number of sets that stayed", async () => {
        const run = evacuation(25, { lords: 1 })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.notices.at(-1)).toMatchObject({ kind: "station_result", data: { castle: "Ada's Keep", outcome: "partial", destination: `Ally (${ALLY_X}:${ALLY_Y})`, left: 2 } })
        expect(run.sent("mcm"), "the army that left is still called home").toHaveLength(1)
    })

    test("the limit on commanders names itself as the reason", async () => {
        const run = evacuation(25, { options: { stationMaxCommanders: 1 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Keep", 2]])
    })

    test("a dry run names a different commander for each army, keeps to the limit, and says when it has none", async () => {
        const lids = run => run.logs.filter(([key]) => key == "dryRunCds").map(([, json]) => JSON.parse(json).LID)
        const all = evacuation(25, { options: { stationDryRun: true } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(lids(all)).toEqual([1, 2, 3])

        const capped = evacuation(25, { options: { stationDryRun: true, stationMaxCommanders: 2 } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(lids(capped)).toEqual([1, 2])
        expect(leftHome(capped)).toEqual([["stationSetsLeftHomeCap", "Ada's Keep", 1]])

        const short = evacuation(25, { lords: 2, options: { stationDryRun: true } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(lids(short)).toEqual([1, 2])
        expect(leftHome(short)).toEqual([["stationSetsLeftHomeNoCommander", "Ada's Keep", 1]])
    })
})

describe("several castles under attack share the commanders", () => {
    const bySource = run => Object.groupBy(stations(run), ([, castle]) => castle)

    test("with a limit of 3 and two castles of three armies each, both get their first army out before either gets a third", async () => {
        const run = castlesWith(25, { lords: 6, options: { stationMaxCommanders: 3 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 660 })
        await vi.advanceTimersByTimeAsync(800 * S)
        const sent = bySource(run)
        expect(sent[KEEP]).toHaveLength(2)
        expect(sent[OUTPOST]).toHaveLength(1)
        expect(new Set(stations(run).map(([, , commander]) => commander)).size).toBe(3)
        expect(results(run)).toMatchObject({ "Ada's Keep": { outcome: "partial", left: 1 }, "Ada's Outpost": { outcome: "partial", left: 2 } })
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Keep", 1], ["stationSetsLeftHomeCap", "Ada's Outpost", 2]])
    })

    test("with 3 commanders and no limit, the second castle gets one for its first army and never pays for the gates", async () => {
        const run = castlesWith(25, { options: { stationGateFallback: 1 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 660 })
        await vi.advanceTimersByTimeAsync(800 * S)
        const sent = bySource(run)
        expect(run.sent("mos")).toEqual([])
        expect(sent[KEEP]).toHaveLength(2)
        expect(sent[OUTPOST]).toHaveLength(1)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeNoCommander", "Ada's Keep", 1], ["stationSetsLeftHomeNoCommander", "Ada's Outpost", 2]])
    })

    test("a castle attacked while another holds a commander for its second army takes that commander for its first", async () => {
        const run = castlesWith(25, { lords: 2 })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(425 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP])
        expect(run.commander.isClaimed(2), "kept for the Keep's second army").toBe(true)

        run.attack({ id: 2, castle: 1, lands: 60 })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1], [OUTPOST, 2]])
    })

    test("a castle whose troops leave before the first one's commanders can be home is given one before the first castle's later armies", async () => {
        const run = castlesWith(25)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 920 })
        await vi.advanceTimersByTimeAsync(600 * S)
        expect(bySource(run)[KEEP], "the Keep sends two armies, and the third commander waits for the outpost").toHaveLength(2)
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(bySource(run)[OUTPOST]?.length).toBeGreaterThanOrEqual(1)
    })

    test("a commander is asked for a later army only once the army before it has left", async () => {
        const run = castlesWith(25)
        run.attack({ lands: 3600 })
        await vi.advanceTimersByTimeAsync((3600 - 180 - 60) * S)
        expect(run.commander.freeCommanderCount("1-3"), "one kept for the first army, 4 minutes before it leaves").toBe(2)
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(stations(run)).toHaveLength(1)
        expect(run.commander.freeCommanderCount("1-3"), "one away, one kept for the second army").toBe(1)
    })

    test("armies of two castles never start less than 5 seconds apart", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = castlesWith(25, { lords: 6 })
            run.attack({ id: 1, castle: 0, lands: 600 })
            run.attack({ id: 2, castle: 1, lands: 600 + seed % 60 })
            await vi.advanceTimersByTimeAsync(800 * S)
            const at = run.sentAt("cds").toSorted((a, b) => a - b)
            expect(at, `seed ${seed}`).toHaveLength(6)
            expect(Math.min(...gaps(at)), `seed ${seed}`).toBeGreaterThanOrEqual(5 * S)
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    test("a castle whose station the game never answers does not hold up another castle's troops", async () => {
        const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50" }, replies: { cds: p => p.SID == KEEP ? "silent" : 0 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 601 })
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
        await vi.advanceTimersByTimeAsync(40 * S)
        expect(results(run)).toMatchObject({ "Ada's Keep": { outcome: "unprotected" }, "Ada's Outpost": { outcome: "stationed" } })
    })

    test("no station is sent after its castle's attack has landed, however long it waited its turn", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50" }, replies: { cds: p => p.SID == KEEP ? "silent" : 0 } })
            run.attack({ id: 1, castle: 0, lands: 600 })
            await vi.advanceTimersByTimeAsync(535 * S)
            run.attack({ id: 2, castle: 1, lands: 13 })
            await vi.advanceTimersByTimeAsync(120 * S)
            for (const [at, castle] of stations(run))
                expect(castle == KEEP || at <= 546, `seed ${seed}: the outpost's attack lands at 548 s, sent at ${at}`).toBe(true)
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    const marchOut = (run, lordID) => run.commander.movementEvents.emit("outgoing", { lord: { lordID }, owner: { ownerID: ME }, targetOwner: { ownerID: -1 } })
    const marchHome = (run, lordID) => run.commander.movementEvents.emit("return", { lord: { lordID }, owner: { ownerID: ME }, targetOwner: { ownerID: ME } })
    const reservedFor = (run, castle) => run.logs.filter(([key, name]) => key == "stationCommanderReserved" && name == castle).length

    test("the castle that leaves now takes the commander an attack holds, not the castle that asked first and leaves minutes later", async () => {
        const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50", stationGateFallback: 1 } })
        await run.commander.waitForCommanderAvailable("1-2")
        await run.commander.waitForCommanderAvailable("1-2")
        marchOut(run, 2)
        run.attack({ id: 1, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        run.attack({ id: 2, castle: 0, lands: 60 })
        await vi.advanceTimersByTimeAsync(200 * S)
        marchHome(run, 2)
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1], [OUTPOST, 2]])
        expect(run.sent("mos"), "a commander was there for each castle").toEqual([])
    })

    test("a castle that is not leaving yet takes no commander from an attack when another castle leaves", async () => {
        const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50" } })
        await run.commander.waitForCommanderAvailable("1-2")
        await run.commander.waitForCommanderAvailable("1-2")
        run.attack({ id: 1, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        run.attack({ id: 2, castle: 0, lands: 60 })
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1]])
        expect(run.commander.isClaimed(2), "the outpost's troops leave at 540 s, and the attack keeps its commander until then").toBe(false)
        await vi.advanceTimersByTimeAsync(41 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1], [OUTPOST, 2]])
    })

    test("a later army that leaves now sends the commander it takes from an attack, and a castle that leaves minutes later never holds it", async () => {
        const run = castlesWith(15, { lords: 2 })
        expect((await run.commander.waitForCommanderAvailable("2")).lordID).toBe(2)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 920 })
        await vi.advanceTimersByTimeAsync(505 * S)
        expect(run.commander.isClaimed(2), "the outpost asked at 500 s and leaves at 800 s").toBe(false)
        await vi.advanceTimersByTimeAsync(60 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander]), "the Keep's second army left by 540 s").toEqual([[KEEP, 1], [KEEP, 2]])
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(bySource(run)[OUTPOST], "both commanders were home before the outpost's troops left").toHaveLength(2)
        expect(results(run)).toMatchObject({ "Ada's Keep": { outcome: "stationed" }, "Ada's Outpost": { outcome: "stationed" } })
    })

    test("a later army leaves the attack its commander when another castle's first army needs it before the troops are home", async () => {
        const run = castlesWith(15, { lords: 2 })
        expect((await run.commander.waitForCommanderAvailable("2")).lordID).toBe(2)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 800 })
        await vi.advanceTimersByTimeAsync(679 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1]])
        expect(run.commander.isClaimed(2), "the outpost's troops leave at 680 s, and the attack keeps its commander until then").toBe(false)
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1], [OUTPOST, 2]])
    })

    test("a commander that comes home goes to the castle that leaves first, whichever asked first", async () => {
        const run = autoStation({ options: { commanderWhiteList: "1-50" } })
        await run.commander.waitForCommanderAvailable("1")
        marchOut(run, 1)
        run.attack({ id: 1, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        run.attack({ id: 2, castle: 0, lands: 60 })
        await vi.advanceTimersByTimeAsync(2 * S)
        marchHome(run, 1)
        await vi.advanceTimersByTimeAsync(10 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1]])
    })

    test("a castle that leaves much later holds no commander while another castle's armies go out, and still gets one for its first", async () => {
        const run = castlesWith(25)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 0, lands: 3 * 3600 })
        run.attack({ id: 3, castle: 1, lands: 3600 })
        await vi.advanceTimersByTimeAsync(3000 * S)
        expect(reservedFor(run, "Ada's Outpost"), "its troops leave at 3420 s, so it asks at 3120 s").toBe(0)
        expect(bySource(run)[KEEP], "the Keep's third army left the last commander for the outpost").toHaveLength(2)
        await vi.advanceTimersByTimeAsync(125 * S)
        expect(reservedFor(run, "Ada's Outpost")).toBe(1)
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(bySource(run)[OUTPOST]).toHaveLength(1)
    })

    test("a later army that left the last free commander for another castle takes one that comes home meanwhile", async () => {
        const run = castlesWith(25, { lords: 4 })
        await run.commander.waitForCommanderAvailable("4")
        marchOut(run, 4)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 0, lands: 3 * 3600 })
        run.attack({ id: 3, castle: 1, lands: 3600 })
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(bySource(run)[KEEP]).toHaveLength(2)
        marchHome(run, 4)
        await vi.advanceTimersByTimeAsync(20 * S)
        expect(bySource(run)[KEEP], "two commanders are free now: one for the Keep's third army, one for the outpost").toHaveLength(3)
    })

    test("three castles attacked together all get out with the shortest lead, though an army started just before", async () => {
        for (const seed of [1, 2, 3, 7, 42, 99, 1234, 12345]) {
            seeded(seed)
            const run = autoStation({ castles: HOLDS.slice(0, 3), commanders: commanders(3), options: { commanderWhiteList: "1-50", stationLeadSeconds: 20 } })
            for (const castle of [0, 1, 2])
                run.attack({ id: castle + 1, castle, lands: 600 })
            for (const seconds of [559, 20]) {
                await vi.advanceTimersByTimeAsync(seconds * S)
                run.bot.xtHandler.emit("crm", { A: { M: { D: 0 } } }, 0)
            }
            await vi.advanceTimersByTimeAsync(100 * S)
            expect(Object.values(results(run)).map(result => result.outcome), `seed ${seed}`).toEqual(["stationed", "stationed", "stationed"])
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    test("six castles attacked in the same minute all get out within the default lead, each at most one gap after its time", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = autoStation({ castles: HOLDS, commanders: commanders(6), options: { commanderWhiteList: "1-50" } })
            for (const castle of HOLDS.keys())
                run.attack({ id: castle + 1, castle, lands: 600 + castle * seed % 60 })
            await vi.advanceTimersByTimeAsync(700 * S)
            const sent = stations(run)
            expect(Object.values(results(run)).map(result => result.outcome), `seed ${seed}`).toEqual(Array(6).fill("stationed"))
            for (const [at, castle] of sent) {
                const lands = 600 + HOLDS.findIndex(([, id]) => id == castle) * seed % 60
                expect(at, `seed ${seed}: castle ${castle}, attacked at ${lands} s, left at ${at} s`).toBeLessThanOrEqual(lands - 60 + 10.1)
            }
            expect(Math.min(...gaps(sent.map(([at]) => at))), `seed ${seed}`).toBeGreaterThanOrEqual(5)
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    test("a castle attacked while another castle's later army waits its turn takes that army's commander for its first", async () => {
        const run = castlesWith(25, { lords: 2 })
        await run.commander.waitForCommanderAvailable("2")
        marchOut(run, 2)
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(480.9 * S)
        run.bot.xtHandler.emit("crm", { A: { M: { D: 0 } } }, 0)
        marchHome(run, 2)
        await vi.advanceTimersByTimeAsync(0.5 * S)
        expect(run.commander.isClaimed(2), "held for the Keep's second army, which waits 5 to 10 s after the carts").toBe(true)
        run.attack({ id: 2, castle: 1, lands: 20 })
        await vi.advanceTimersByTimeAsync(19 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander])).toEqual([[KEEP, 1], [OUTPOST, 2]])
    })

    test("a first army goes before another castle's later army that waited its turn longer", async () => {
        const run = castlesWith(25)
        await run.commander.waitForCommanderAvailable("2")
        marchOut(run, 2)
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 663 })
        await vi.advanceTimersByTimeAsync(480.9 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP])
        run.bot.xtHandler.emit("crm", { A: { M: { D: 0 } } }, 0)
        marchHome(run, 2)
        await vi.advanceTimersByTimeAsync(20 * S)
        expect(stations(run).map(([, castle, commander]) => [castle, commander]), "the Keep's second army had its commander 2 s before the outpost's troops left").toEqual([[KEEP, 1], [OUTPOST, 3], [KEEP, 2]])
    })
})

describe("the game's answer to a station", () => {
    const stray = (run, sourceId, MID) => run.bot.xtHandler.emit("cds", { A: { M: { MID, T: 1, KID: 0, OID: ME, SID: ME, TID: 3, TT: 120, PT: 0, HBW: -1, TA: [1, ALLY_X, ALLY_Y, 555], SA: [1, 150, 250, sourceId] } } }, 0)

    test("an answer about another castle's troops going to the same alliance castle is not taken for this castle's", async () => {
        const run = autoStation({ replies: { cdsAfter: () => 2 * S } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")).toHaveLength(1)
        stray(run, OUTPOST, 555_555)
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("mcm").map(p => p.MID)).toEqual([STATIONED_MID])
    })

    test("a refusal goes to the station that was sent first, and the later one still gets its own answer", async () => {
        const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50" }, replies: { cds: p => p.SID == KEEP ? "silent" : 0, cdsAfter: () => 20 * S } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 601 })
        await vi.advanceTimersByTimeAsync(555 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
        run.bot.xtHandler.emit("cds", {}, 88)
        await vi.advanceTimersByTimeAsync(45 * S)
        expect(results(run)).toMatchObject({ "Ada's Keep": { outcome: "unprotected" }, "Ada's Outpost": { outcome: "stationed" } })
        expect(run.keys()).not.toContain("stationTimedOut")
    })

    test("a refusal that may be another castle's is settled by the castle list: troops that left are sent once, troops still home go to the next castle", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { commanderWhiteList: "1-50", stationGateFallback: 1 }, replies: { cds: p => p.SID == KEEP ? "gone" : p.TX == ALLY_X ? 131 : 0 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        run.attack({ id: 2, castle: 1, lands: 620 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds").map(p => [p.SID, p.TX]), "the outpost's refusal went to the Keep's station, which was sent first").toEqual([[KEEP, ALLY_X], [OUTPOST, ALLY_X], [OUTPOST, 400]])
        expect(results(run)).toMatchObject({ "Ada's Keep": { outcome: "stationed" }, "Ada's Outpost": { outcome: "stationed", destination: "Far (400:400)" } })
        expect(run.sent("mos")).toEqual([])
    })

    test("a castle refused within 5 minutes of another castle's unanswered station is still protected", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { commanderWhiteList: "1-50", stationGateFallback: 1 }, replies: { cds: p => p.SID == KEEP ? "silent" : p.TX == ALLY_X ? 131 : 0, dcl: "silent" } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600 * S)
        run.replies.dcl = undefined
        run.attack({ id: 2, castle: 1, lands: 120 })
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("cds").filter(p => p.SID == OUTPOST).map(p => p.TX)).toEqual([ALLY_X, 400])
        expect(results(run)["Ada's Outpost"]).toMatchObject({ outcome: "stationed", destination: "Far (400:400)" })
        expect(run.sent("mos")).toEqual([])
    })

    test("an unanswered station whose troops the castle list shows at home is not sent again and opens no gates", async () => {
        const run = autoStation({ members: [ALLY, FAR], options: { stationGateFallback: 1 }, replies: { cds: p => p.TX == ALLY_X ? "silent" : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(600 * S)
        expect(run.sent("cds").map(p => p.TX)).toEqual([ALLY_X])
        expect(run.sent("mos")).toEqual([])
    })

    test("a castle list asked for before an unanswered station, and answered after its wait ran out, does not send the troops again", async () => {
        const run = autoStation({ members: [ALLY, FAR], options: { stationGateFallback: 1 }, replies: { cds: p => p.TX == ALLY_X ? "gone" : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(539.9 * S)
        const stale = run.castleList()
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("cds")).toHaveLength(1)
        const [cdsAt] = run.sentAt("cds")
        await vi.advanceTimersByTimeAsync(cdsAt + 50 * S + 10 - Date.now())
        run.bot.xtHandler.emit("dcl", stale, 0)
        await vi.advanceTimersByTimeAsync(30 * S)
        expect(run.sent("cds").map(p => p.TX), "the troops left with the first station; a second gets MOVEMENT_HAS_NO_UNITS").toEqual([ALLY_X])
        expect(run.sent("mos")).toEqual([])
    })

    test("an unanswered station whose troops left counts as sent: they are never sent again, and the next armies follow", async () => {
        let calls = 0
        const run = evacuation(25, { replies: { cds: () => ++calls == 1 ? "gone" : 0 } })
        await vi.advanceTimersByTimeAsync(800 * S)
        const frames = run.sent("cds")
        expect(frames.map(frame => frame.A.length)).toEqual([10, 10, 5])
        expect(new Set(frames.flatMap(types)).size).toBe(25)
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", left: null })
    })

    test("an attack seen at the last moment still gets its second try in before the last 2 seconds", async () => {
        const run = autoStation({ members: [ALLY, FAR], replies: { cds: p => p.TX == ALLY_X ? 131 : 0 } })
        run.attack({ lands: 8 })
        await vi.advanceTimersByTimeAsync(8 * S)
        expect(stations(run).map(([at]) => at <= 6)).toEqual([true, true])
        expect(run.notices.at(-1).data).toMatchObject({ outcome: "stationed", destination: "Far (400:400)" })
    })

    test("after a refusal the next castle is asked 1.5 to 3 seconds later, never at once", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = autoStation({ members: [ALLY, FAR], replies: { cds: p => p.TX == ALLY_X ? 131 : 0 } })
            run.attack()
            await vi.advanceTimersByTimeAsync(600 * S)
            expect(run.sent("cds").map(p => p.TX)).toEqual([ALLY_X, 400])
            const [gap] = gaps(run.sentAt("cds"))
            expect(gap, `seed ${seed}`).toBeGreaterThanOrEqual(1.5 * S)
            expect(gap, `seed ${seed}`).toBeLessThanOrEqual(3 * S + 100)
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    test("after a refusal that came late, the next castle is still asked 1.5 to 3 seconds after it, not at once", async () => {
        for (const seed of [1, 7, 42, 99, 12345]) {
            seeded(seed)
            const run = autoStation({ members: [ALLY, FAR], replies: { cds: p => p.TX == ALLY_X ? "silent" : 0 } })
            run.attack()
            await vi.advanceTimersByTimeAsync(541 * S)
            expect(run.sent("cds")).toHaveLength(1)
            await vi.advanceTimersByTimeAsync(run.sentAt("cds")[0] + 20 * S - Date.now())
            const refusedAt = Date.now()
            run.bot.xtHandler.emit("cds", {}, 131)
            await vi.advanceTimersByTimeAsync(10 * S)
            expect(run.sent("cds").map(p => p.TX)).toEqual([ALLY_X, 400])
            const gap = run.sentAt("cds")[1] - refusedAt
            expect(gap, `seed ${seed}`).toBeGreaterThanOrEqual(1.5 * S)
            expect(gap, `seed ${seed}`).toBeLessThanOrEqual(3 * S + 100)
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
    })

    test("a refusal that comes after a station's wait ran out is not taken for the next castle's", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { commanderWhiteList: "1-50" }, replies: { cds: p => p.SID == KEEP ? "silent" : 0, cdsAfter: () => 20 * S, dcl: "silent" } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(595 * S)
        expect(run.keys()).toContain("stationTimedOut")
        run.replies.dcl = undefined
        run.attack({ id: 2, castle: 1, lands: 105 })
        await vi.advanceTimersByTimeAsync(50 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
        run.bot.xtHandler.emit("cds", {}, 131)
        await vi.advanceTimersByTimeAsync(55 * S)
        expect(stations(run).map(([, castle]) => castle), "the outpost's own answer came 20 s after it asked").toEqual([KEEP, OUTPOST])
        expect(results(run)).toMatchObject({ "Ada's Outpost": { outcome: "stationed", destination: `Ally (${ALLY_X}:${ALLY_Y})` } })
    })

    test("a station left without an answer for 5 minutes no longer takes the next castle's refusal", async () => {
        const run = autoStation({ commanders: commanders(2), members: [ALLY, FAR], options: { commanderWhiteList: "1-50" }, replies: { cds: p => p.SID == KEEP ? "silent" : p.TX == ALLY_X ? 131 : 0 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600 * S)
        run.attack({ id: 2, castle: 1, lands: 400 })
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(run.sent("cds").filter(p => p.SID == OUTPOST).map(p => p.TX)).toEqual([ALLY_X, 400])
        expect(results(run)).toMatchObject({ "Ada's Outpost": { outcome: "stationed", destination: "Far (400:400)" } })
    })
})

describe("coming home", () => {
    test("the troops are recalled 60 seconds after the last attack lands, with the stationed march's id", async () => {
        const { attack, sent } = autoStation()
        attack({ id: 1, lands: 600 })
        attack({ id: 2, lands: 630 })

        await vi.advanceTimersByTimeAsync(689 * S)
        expect(sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
    })

    test("an attack seen while the troops are away keeps them away until it lands too", async () => {
        const { attack, sent } = autoStation()
        attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(630 * S)
        attack({ id: 2, lands: 300 })

        await vi.advanceTimersByTimeAsync(300 * S)
        expect(sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(sent("mcm")).toHaveLength(1)
        expect(sent("cds")).toHaveLength(1)
    })

    test("attacks leave the castle again only once the troops are called home", async () => {
        const { attack, commander } = autoStation()
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(509 * S)
        expect(commander.isCastleLocked(0, 100, 200), "free until 30 s before the troops leave").toBe(false)
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(true)
        await vi.advanceTimersByTimeAsync(140 * S)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(true)
        await vi.advanceTimersByTimeAsync(21 * S)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
    })

    describe("with more than one attack on the way", () => {
        const MIN = 60
        const twoAttacks = (secondLands, extra = {}) => {
            const run = autoStation(extra)
            run.attack({ lands: 600 })
            run.attack({ id: 43, lands: secondLands })
            return run
        }

        test("a long gap brings the troops home, frees the castle for attacks, and they leave again before the next landing", async () => {
            const second = 600 + 120 * MIN
            const { sent, sentAt, commander, stock } = twoAttacks(second)
            await vi.advanceTimersByTimeAsync(661 * S)
            expect(sent("mcm")).toHaveLength(1)
            await vi.advanceTimersByTimeAsync(130 * S)
            expect(stock.get(KEEP)[ARCHER]).toBe(200)
            expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
            expect(sent("cds")).toHaveLength(1)

            await vi.advanceTimersByTimeAsync((second - 800) * S)
            expect(sent("cds")).toHaveLength(2)
            expect(sentAt("cds")[1]).toBeLessThan(START + second * S)
            expect(stock.get(KEEP)[ARCHER]).toBe(0)
            await vi.advanceTimersByTimeAsync(200 * S)
            expect(sent("mcm")).toHaveLength(2)
        })

        test("the battle report ends the wait before a long gap's recall too", async () => {
            const { sent, battleReport } = twoAttacks(600 + 120 * MIN)
            await vi.advanceTimersByTimeAsync(601 * S)
            battleReport()
            await vi.advanceTimersByTimeAsync(7 * S)
            expect(sent("mcm")).toHaveLength(1)
        })

        test("a gap too short to attack in keeps the troops away until the last attack is over", async () => {
            const { sent, commander } = twoAttacks(600 + 30 * MIN)
            await vi.advanceTimersByTimeAsync((600 + 29 * MIN) * S)
            expect(sent("mcm")).toEqual([])
            expect(commander.isCastleLocked(0, 100, 200), "nobody is home to attack").toBe(true)
            await vi.advanceTimersByTimeAsync(130 * S)
            expect(sent("mcm")).toHaveLength(1)
            expect(sent("cds")).toHaveLength(1)
        })

        test("an attack seen during the gap moves the troops out for it", async () => {
            const { attack, sent, sentAt } = twoAttacks(600 + 120 * MIN)
            await vi.advanceTimersByTimeAsync(1000 * S)
            attack({ id: 44, lands: 300 })
            await vi.advanceTimersByTimeAsync(299 * S)
            expect(sent("cds")).toHaveLength(2)
            expect(sentAt("cds")[1]).toBeLessThan(START + 1300 * S)
        })

        test("a refused recall is asked again in the gap", async () => {
            const { sent } = twoAttacks(600 + 120 * MIN, { replies: { mcm: tries => tries == 0 ? 114 : 0 } })
            await vi.advanceTimersByTimeAsync(670 * S)
            expect(sent("mcm")).toHaveLength(2)
        })
    })

    test("troops that turn up while the others are away may attack, but not the reserve", async () => {
        const { attack, commander, bot, stock, castleList } = autoStation({ options: { stationReserve: [{ castle: { kingdom: 0, id: KEEP }, troop: PIKE, stationKeep: 100 }] } })
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(stock.get(KEEP)[PIKE]).toBe(100)
        expect(commander.isCastleLocked(0, 100, 200), "only the reserve is home").toBe(true)

        stock.get(KEEP)[ARCHER] = 70
        bot.xtHandler.emit("dcl", castleList(), 0)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
        const { castles } = require(path.join(repo, "protocols.js"))
        const keep = castles.find(castle => castle.id == KEEP)
        const home = wodID => keep.unitInventory.find(unit => unit.unitInfo?.wodID == wodID).amount
        commander.holdBack(keep)
        expect([home(ARCHER), home(PIKE), home(RAM)]).toEqual([70, 0, 50])
        commander.releaseHeldBack()
        expect([home(ARCHER), home(PIKE), home(RAM)]).toEqual([70, 100, 50])

        const back = seconds => ({ soonest: Date.now() + seconds * S, latest: Date.now() + seconds * S })
        expect(commander.refusesReturn(0, 100, 200, back(20)), "home before the landing").toBe(true)
        expect(commander.refusesReturn(0, 100, 200, back(120)), "home after it").toBe(false)
        expect(commander.refusesReturn(0, 100, 200, undefined), "nobody knows when").toBe(true)
    })

    test("before the troops leave, an attack is refused only when it would come home after they left and before the landing", async () => {
        const { attack, commander } = autoStation()
        attack({ lands: 600 })
        const refused = seconds => commander.refusesReturn(0, 100, 200, { soonest: Date.now() + seconds * S, latest: Date.now() + seconds * S })
        expect([300, 580, 700].map(refused)).toEqual([false, true, false])
        expect(commander.refusesReturn(0, 100, 200, undefined)).toBe(false)
    })

    test("a maintenance keeps the castle shut while the troops are away", async () => {
        const { bot, commander, stock, castleList } = autoStation({ options: { stationOnMaintenance: true } })
        bot.xtHandler.emit("ssd", {}, 0)
        await vi.advanceTimersByTimeAsync(35 * 60 * S)
        stock.get(KEEP)[ARCHER] = 70
        bot.xtHandler.emit("dcl", castleList(), 0)
        expect(commander.isCastleLocked(0, 100, 200)).toBe(true)
    })

    test("recalled while still marching out, the commander is free only once the march home ends", async () => {
        const { attack, commander } = autoStation({ stationMarch: 300 })
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(commander.takeFreeCommander("1"), "away with the station").toBeUndefined()
        await vi.advanceTimersByTimeAsync(239 * S)
        expect(commander.takeFreeCommander("1"), "recalled at 660 s, home at 781 s").toBeUndefined()
        await vi.advanceTimersByTimeAsync(10 * S)
        expect(commander.takeFreeCommander("1"), "the game frees the commander a few seconds after the march home ends").toBeUndefined()
        await vi.advanceTimersByTimeAsync(5 * S)
        expect(commander.takeFreeCommander("1")?.lordID).toBe(1)
        await vi.advanceTimersByTimeAsync(100 * S)
        expect(commander.takeFreeCommander("1"), "the station's own arrival time frees nothing a second time").toBeUndefined()
    })

    test("a refused recall keeps the commander held, since the troops are still out", async () => {
        const { attack, commander, keys } = autoStation({ replies: { mcm: 114 } })
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(keys()).toContain("stationRecallRefused")
        expect(commander.takeFreeCommander("1")).toBeUndefined()
        expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
    })

    test("an attack seen while the recall is on its way starts a new evacuation", async () => {
        const { attack, sent } = autoStation()
        attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(660.01 * S)
        expect(sent("mcm")).toHaveLength(1)
        attack({ id: 2, lands: 400 })
        await vi.advanceTimersByTimeAsync(339 * S)
        expect(sent("cds")).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(sent("cds"), "the troops, home again by then, leave for the second attack").toHaveLength(2)
    })

    test("an attack seen between two recalls keeps the armies not yet called home stationed until it is over, and opens no gates", async () => {
        const run = evacuation(11, { options: { stationGateFallback: 1 } })
        await vi.advanceTimersByTimeAsync(660.1 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        run.attack({ id: 43, lands: 100 })
        await vi.advanceTimersByTimeAsync(150 * S)
        expect(run.sent("mcm"), "the second army stays while the new attack is on its way").toHaveLength(1)
        await vi.advanceTimersByTimeAsync(20 * S)
        expect(run.sent("mcm"), "called home 60 seconds after the new attack lands").toHaveLength(2)
        expect(new Set(run.sent("mcm").map(frame => frame.MID)).size, "each army recalled once").toBe(2)
        expect(run.sent("mos")).toEqual([])
    })

    test("the army called home before a new attack is seen leaves again before it lands, while the army still away stays", async () => {
        const run = evacuation(11)
        await vi.advanceTimersByTimeAsync(660.1 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        run.attack({ id: 43, lands: 400 })
        await vi.advanceTimersByTimeAsync(345 * S)
        expect(run.stock.get(KEEP)[700], "the first army's soldiers came home and left again").toBe(0)
        expect(run.sent("mcm"), "the second army stays while the new attack is on its way").toHaveLength(1)
        const [first, , again] = run.sent("cds")
        expect(run.sent("cds")).toHaveLength(3)
        expect(again.A, "the first army's 10 troop types, 1,000 soldiers").toEqual(first.A)
        expect(run.sentAt("cds")[2]).toBeLessThan(START + (660.1 + 400) * S)
        expect(run.notices.filter(n => n.kind == "station_result").map(n => n.data.outcome)).toEqual(["stationed", "stationed"])
        expect(run.status()).toMatchObject({ reasonKey: "statusStationed" })
        expect(run.commander.isCastleLocked(0, 100, 200), "no attack leaves while troops are away").toBe(true)
        await vi.advanceTimersByTimeAsync(130 * S)
        expect(run.sent("mcm"), "both armies away are called home once the new attack is over").toHaveLength(3)
        expect(new Set(run.sent("mcm").map(frame => frame.MID)).size, "each army recalled once").toBe(3)
        expect(run.sent("mos")).toEqual([])
    })

    test("with a limit of 2 commanders, the army called home before a new attack leaves again once its commander is home", async () => {
        const run = evacuation(11, { options: { stationMaxCommanders: 2 } })
        await vi.advanceTimersByTimeAsync(660.1 * S)
        run.attack({ id: 43, lands: 400 })
        await vi.advanceTimersByTimeAsync(399.8 * S)
        const inKeep = Object.values(run.stock.get(KEEP)).reduce((a, b) => a + b, 0)
        expect(inKeep, "no soldier is home when the second attack lands").toBe(0)
        expect(leftHome(run)).toEqual([])
        expect(run.sent("cds"), "the first army, home since 781 s, leaves again").toHaveLength(3)
    })

    test("with a limit of 2 commanders, the army still away counts against it when the castle evacuates again", async () => {
        const run = evacuation(21, { options: { stationMaxCommanders: 2 } })
        await vi.advanceTimersByTimeAsync(660.1 * S)
        run.attack({ id: 43, lands: 400 })
        await vi.advanceTimersByTimeAsync(399.8 * S)
        expect(leftHome(run), "a third army stays home each time: the second army is away throughout").toEqual([
            ["stationSetsLeftHomeCap", "Ada's Keep", 1], ["stationSetsLeftHomeCap", "Ada's Keep", 1]])
        expect(run.sent("cds")).toHaveLength(3)
    })

    test("with a limit of 2 commanders, no army leaves with a commander still stationed, whatever the gaps between armies", async () => {
        const runs = []
        for (let seed = 1; seed <= 40; seed++) {
            seeded(seed * 7919)
            const run = evacuation(21, { options: { stationMaxCommanders: 2 } })
            await vi.advanceTimersByTimeAsync(660.1 * S)
            run.attack({ id: 43, lands: 400 })
            await vi.advanceTimersByTimeAsync(399.8 * S)
            runs.push({ seed, busySends: run.busySends.length, leftHome: leftHome(run).length, stations: run.sent("cds").length, mostAway: Math.max(...run.awayAtSends) })
            vi.restoreAllMocks()
            vi.useRealTimers()
        }
        expect(runs.filter(run => run.busySends != 0 || run.leftHome != 2 || run.stations != 3 || run.mostAway > 2)).toEqual([])
    })

    test("with a limit of 1 commander, another castle's troops wait for an army called home to arrive, even once its castle's threat is over", async () => {
        const run = castlesWith(5, { options: { stationMaxCommanders: 1 } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600.1 * S)
        run.attack({ id: 2, castle: 1, lands: 199.9 })
        await vi.advanceTimersByTimeAsync(180 * S)
        const home = (run.sentAt("mcm")[0] - START) / S + 0.05 + RETURN_MARCH
        expect(run.sent("mcm"), "the Keep's army is called home 60 seconds after the landing").toHaveLength(1)
        expect(stations(run).map(([, castle]) => castle), "the Outpost's troops wait while that army marches home").toEqual([KEEP])
        await vi.advanceTimersByTimeAsync(19.8 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
        expect(stations(run)[1][0], "they leave once it is home").toBeGreaterThan(home)
        expect(run.awayAtSends, "never 2 commanders away at once").toEqual([1, 1])
        expect(soldiersHome(run, OUTPOST), "and are out before the attack lands").toBe(0)
        expect(run.busySends).toEqual([])
    })

    test("a recall whose reply names no march keeps the commander until the game's list shows its march home is over", async () => {
        const run = castlesWith(5, { lords: 1, stationMarch: 30, replies: { mcmBare: true } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600.1 * S)
        run.attack({ id: 2, castle: 1, lands: 199.9 })
        await vi.advanceTimersByTimeAsync(199.7 * S)
        const home = (run.sentAt("mcm")[0] - START) / S + 0.05 + RETURN_MARCH
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
        expect(stations(run)[1][0], "the Outpost's troops leave with it once the game has freed it").toBeGreaterThan(home + GAME_FREES)
        expect(run.busySends).toEqual([])
        expect(soldiersHome(run, OUTPOST)).toBe(0)
    })

    test("a recall whose reply names no march, with no movement list either, keeps the commander busy", async () => {
        const run = castlesWith(5, { lords: 1, stationMarch: 30, replies: { mcmBare: true, gam: "silent" } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600.1 * S)
        run.attack({ id: 2, castle: 1, lands: 199.9 })
        await vi.advanceTimersByTimeAsync(199.7 * S)
        expect(stations(run).map(([, castle]) => castle), "nothing says it is home, so no army leaves with it").toEqual([KEEP])
        expect(run.busySends).toEqual([])
        expect(run.keys()).toContain("stationNoCommander")
    })

    test("the army still away is called home when that new attack is called off before the troops leave again", async () => {
        const run = evacuation(11)
        await vi.advanceTimersByTimeAsync(660.1 * S)
        run.attack({ id: 43, lands: 400 })
        await vi.advanceTimersByTimeAsync(100 * S)
        run.bot.xtHandler.emit("mrm", { MID: 43 }, 0)
        await vi.advanceTimersByTimeAsync(70 * S)
        expect(run.sent("cds")).toHaveLength(2)
        expect(new Set(run.sent("mcm").map(frame => frame.MID)).size).toBe(2)
        expect(run.commander.isCastleLocked(0, 100, 200)).toBe(false)
    })

    test("an attack called off before the troops leave moves nothing and frees the castle", async () => {
        const { bot, attack, sent, commander } = autoStation()
        attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(520 * S)
        bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(sent("cds")).toEqual([])
        expect(commander.isCastleLocked(0, 100, 200)).toBe(false)
        expect(commander.takeFreeCommander("1")?.lordID, "the held commander is back in the pool").toBe(1)
    })
})

describe("troops an army brought home, under a limit on commanders", () => {
    /**
     * Two armies away and three commanders. The first army is called home, after the battle report or 60 s after the
     * landing, and a new attack is seen 0.1 s later, before the second is called. It lands `afterHome` seconds after the
     * first army's march home ends.
     */
    const calledHomeBeforeAttack = async ({ cap, afterHome, recallAfterReport }) => {
        const run = evacuation(11, { lords: 3, options: { stationMaxCommanders: cap, stationRecallAfterReport: recallAfterReport } })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport()
        while (run.sent("mcm").length == 0)
            await vi.advanceTimersByTimeAsync(0.1 * S)
        const home = (run.sentAt("mcm")[0] - START) / S + 0.05 + RETURN_MARCH
        await vi.advanceTimersByTimeAsync(0.1 * S)
        const lands = home + afterHome - (Date.now() - START) / S
        run.attack({ id: 43, lands })
        await vi.advanceTimersByTimeAsync((lands - 0.2) * S)
        return run
    }

    for (const recallAfterReport of [true, false])
        for (const cap of [2, 0])
            for (const afterHome of [10, 30, 62, 66, 70])
                test(`switch ${recallAfterReport ? "on" : "off"}, ${cap ? "limit 2" : "no limit"}: an attack landing ${afterHome} s after they get home finds none home`, async () => {
                    const run = await calledHomeBeforeAttack({ cap, afterHome, recallAfterReport })
                    expect(soldiersHome(run), "the troops the first army brought home left again").toBe(0)
                    expect(leftHome(run)).toEqual([])
                    expect(run.busySends, "no cds names a commander the game still holds").toEqual([])
                    expect(Math.max(...run.awayAtSends), "never more commanders away with troops than the limit").toBeLessThanOrEqual(cap || 3)
                    expect(run.sent("mcm"), "the second army stays away while the new attack is on its way").toHaveLength(1)
                })

    /**
     * The Keep's first army is called home 60 s after the landing, and a new attack on the Keep keeps the second away.
     * Both count against the limit of 2 when an attack on the Outpost, seen at 661 s, has its troops leave.
     */
    const outpostWhileCapped = async lands => {
        const run = evacuation(11, { lords: 3, options: { stationMaxCommanders: 2 } })
        await vi.advanceTimersByTimeAsync(660.1 * S)
        run.attack({ id: 43, lands: 600 })
        await vi.advanceTimersByTimeAsync(0.9 * S)
        run.attack({ id: 44, castle: 1, lands })
        await vi.advanceTimersByTimeAsync((lands - 0.2) * S)
        return run
    }

    test("a castle the limit leaves without a commander moves its troops once an army called home ends its march in time", async () => {
        const run = await outpostWhileCapped(199)
        expect(run.keys()).toContain("stationWaitingForRoom")
        expect(stations(run).filter(([, castle]) => castle == OUTPOST).map(([, , lord]) => lord), "the free commander goes once the march home ends").toEqual([3])
        expect(soldiersHome(run, OUTPOST), "the first set left; the second is over the limit").toBe(100)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Outpost", 1]])
        expect(run.busySends).toEqual([])
        expect(Math.max(...run.awayAtSends)).toBeLessThanOrEqual(2)
    })

    test("a castle the limit leaves without a commander keeps its troops when no march home ends in time", async () => {
        const run = await outpostWhileCapped(124)
        expect(run.keys()).not.toContain("stationWaitingForRoom")
        expect(stations(run).filter(([, castle]) => castle == OUTPOST)).toEqual([])
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Outpost", 2]])
    })
})

describe("coming home after the battle report", () => {
    test("the troops are called home within 15 seconds of the castle's battle report, after a moment to read it, and the log reads the report first", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(620 * S)
        expect(run.sent("mcm")).toEqual([])
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
        expect(run.sentAt("mcm")[0] - (START + 620 * S)).toBeGreaterThanOrEqual(2 * S)
        expect(run.keys().indexOf("stationBattleReport")).toBeLessThan(run.keys().indexOf("stationRecalled"))
    })

    test("without a report the troops are called home 60 seconds after the landing, never sooner, and the log says no report came", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(659.9 * S)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        expect(run.keys()).toContain("stationRecallNoReport")
    })

    test("a report that comes a moment before the landing time still counts", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(599 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(16 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("with a second attack on its way the first report recalls nothing: the troops wait for the second attack's report", async () => {
        const run = autoStation()
        run.attack({ id: 1, lands: 600 })
        run.attack({ id: 2, lands: 700 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(100 * S)
        run.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(5 * S)
        expect(run.sent("mcm"), "the same report heard again is still one report").toEqual([])
        run.battleReport({ id: 5002 })
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("an attack seen after the first one landed starts the wait again", async () => {
        const run = autoStation()
        run.attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(630 * S)
        run.attack({ id: 2, lands: 70 })
        await vi.advanceTimersByTimeAsync(10 * S)
        run.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(119 * S)
        expect(run.sent("mcm"), "60 seconds after the second landing at 700 s").toEqual([])
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("an attack called off after the report keeps the troops away 60 seconds after it, as no report follows a call-off", async () => {
        const run = autoStation()
        run.attack({ id: 1, lands: 600 })
        run.attack({ id: 2, lands: 900 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        run.bot.xtHandler.emit("mrm", { MID: 2 }, 0)
        await vi.advanceTimersByTimeAsync(59.9 * S)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("a report on another castle, on another player's castle, of another name or from before the attack calls nothing home", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 1, castle: 1 })
        run.battleReport({ id: 2, owner: 3 })
        run.battleReport({ id: 3, name: "Bea's Keep" })
        run.battleReport({ id: 4, age: 3600 })
        await vi.advanceTimersByTimeAsync(54.9 * S)
        expect(run.sent("mcm")).toEqual([])
        expect(run.keys()).not.toContain("stationBattleReport")
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("every army of the castle is called home after the report, one at a time", async () => {
        const run = evacuation(25)
        await vi.advanceTimersByTimeAsync(601 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(25 * S)
        expect(run.sent("mcm").map(p => p.MID).sort()).toEqual([STATIONED_MID, STATIONED_MID + 1, STATIONED_MID + 2])
        expect(Math.min(...gaps(run.sentAt("mcm")))).toBeGreaterThanOrEqual(1 * S)
    })

    test("a dry run reads the report and sends no recall", async () => {
        const run = autoStation({ options: { stationDryRun: true } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(601 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toEqual([])
        expect(run.keys()).toEqual(expect.arrayContaining(["stationBattleReport", "dryRunMcm"]))
    })

    test("troops called home after the report leave again when they get home less than the lead before an attack seen meanwhile", async () => {
        const run = autoStation()
        run.attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(601 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(9 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        run.attack({ id: 2, lands: 150 })
        await vi.advanceTimersByTimeAsync(147.9 * S)
        const [first, again] = run.sent("cds")
        expect(again?.A, "the troops home at about 730 s leave before the landing at 760 s").toEqual(first.A)
        expect(run.stock.get(KEEP)[ARCHER] + run.stock.get(KEEP)[PIKE]).toBe(0)
    })

    test("every army called home after the report leaves again for an attack seen meanwhile, though they get home at different times", async () => {
        const run = evacuation(25)
        await vi.advanceTimersByTimeAsync(601 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(24 * S)
        expect(run.sent("mcm")).toHaveLength(3)
        run.attack({ id: 43, lands: 300 })
        await vi.advanceTimersByTimeAsync(299.8 * S)
        const home = Object.values(run.stock.get(KEEP)).reduce((a, b) => a + b, 0)
        expect(home, "no soldier is home when the attack lands at 925 s").toBe(0)
        expect(run.sent("cds")).toHaveLength(6)
    })

    test("a refused recall is sent once more 1.5 to 3 seconds later, and the troops come home", async () => {
        const run = autoStation({ replies: { mcm: n => n == 0 ? 114 : undefined } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        const [first, second] = run.sentAt("mcm")
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload, stationFrames.recall_mcm.payload])
        expect(second - first).toBeGreaterThanOrEqual(1.5 * S)
        expect(second - first).toBeLessThanOrEqual(3.2 * S)
        expect(run.keys()).toContain("stationRecallRefused")
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.commander.takeFreeCommander("1")?.lordID, "home with the troops").toBe(1)
    })

    test("a report heard before the last landing does not stand in for that landing's report", async () => {
        const run = autoStation()
        run.attack({ id: 1, lands: 600 })
        run.attack({ id: 2, lands: 700 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 5001 })
        run.battleReport({ id: 5002 })
        await vi.advanceTimersByTimeAsync(154.9 * S)
        expect(run.sent("mcm"), "both reports came 95 s before the second landing at 700 s").toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("an army whose recall is refused while a new attack shows up stays away and is called home after that attack", async () => {
        const run = autoStation({ replies: { mcm: n => n == 0 ? 114 : undefined } })
        run.attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(660.06 * S)
        expect(run.sent("mcm")).toHaveLength(1)
        run.attack({ id: 2, lands: 100 })
        await vi.advanceTimersByTimeAsync(110 * S)
        expect(run.sent("mcm"), "not sent again while the attack is on its way").toHaveLength(1)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload, stationFrames.recall_mcm.payload])
    })

    test("a recall refused twice is not sent a third time", async () => {
        const run = autoStation({ replies: { mcm: 114 } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(900 * S)
        expect(run.sent("mcm")).toHaveLength(2)
    })

    /** The first attack lands at 600 s and its report comes at 605 s; a second attack shows up `seenAfter` seconds later. */
    const followUp = async ({ seenAfter, lands, ...setup }) => {
        const run = autoStation(setup)
        run.attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(seenAfter * S)
        run.attack({ id: 2, lands })
        await vi.advanceTimersByTimeAsync((lands - 0.1) * S)
        return run
    }

    test("troops called home before an attack shows up leave again when they get home 14 s before it lands", async () => {
        const run = await followUp({ seenAfter: 25, lands: 112 })
        expect(run.sent("mcm"), "called home at about 608 s, home at about 728 s").toHaveLength(1)
        expect(soldiersHome(run), "no soldier is home when the attack lands at 742 s").toBe(0)
        expect(run.sent("cds")).toHaveLength(2)
    })

    test("troops called home before an attack shows up leave again when they get home 52 s before it lands", async () => {
        const run = await followUp({ seenAfter: 25, lands: 150 })
        expect(soldiersHome(run), "no soldier is home when the attack lands at 780 s").toBe(0)
        expect(run.sent("cds")).toHaveLength(2)
    })

    test("troops home before their commander's march is over wait for the commander and leave, rather than stay home", async () => {
        const run = await followUp({ seenAfter: 65, lands: 122 })
        expect(run.keys()).not.toContain("stationNoCommander")
        expect(leftHome(run)).toEqual([])
        expect(soldiersHome(run), "no soldier is home when the attack lands at 792 s").toBe(0)
        const [first, again] = run.sent("cds")
        expect(again?.LID, "the commander that led them home leads them out").toBe(first.LID)
    })

    test("same-named castles in other kingdoms, or of another type, leave the report clear, so the troops come home right after it", async () => {
        const namesakes = [[0, KEEP, 1, 100, 200, "Ada's Keep"], [2, 4001, 12, 300, 300, "Ada's Keep"], [1, 4002, 12, 310, 310, "Ada's Keep"], [0, 2001, 4, 150, 250, "Ada's Keep"]]
        const run = autoStation({ castles: namesakes })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm"), "a report names the kingdom and the area type").toHaveLength(1)
        expect(run.keys()).not.toContain("stationNameShared")
    })

    test("a castle of the same name makes every report ambiguous, so the troops come home 60 seconds after the landing", async () => {
        const twins = [[0, KEEP, 1, 100, 200, "Ada's Keep"], [0, 2001, 4, 150, 250, "Twin"], [0, 2002, 4, 160, 260, "Twin"]]
        const run = autoStation({ castles: twins })
        run.attack({ castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 1, castle: 2 })
        run.battleReport({ id: 2, castle: 1 })
        await vi.advanceTimersByTimeAsync(54.9 * S)
        expect(run.sent("mcm"), "neither report can tell the two outposts apart").toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("the report counts by the castle's area type when the attack was seen, though a march lists the castle with another since", async () => {
        const run = autoStation()
        run.attack({ castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(570 * S)
        run.bot.xtHandler.emit("gam", { O: [], M: [{ M: { MID: 77, T: 2, KID: 0, OID: ME, SID: 3, TID: ME, TT: 300, PT: 0, HBW: -1, TA: [1, 150, 250, 2001], SA: [1, ALLY_X, ALLY_Y, 555] } }] }, 0)
        await vi.advanceTimersByTimeAsync(35 * S)
        run.battleReport({ castle: 1 })
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("soldiers that get home while the castle's armies are leaving leave too, before the attack lands", async () => {
        const run = castlesWith(25, { lords: 4 })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(425 * S)
        expect(run.sent("cds"), "the first of three armies left at 420 s").toHaveLength(1)
        run.ownMarch({ id: 950, home: true, lands: 30, soldiers: { 700: 100 } })
        run.stock.get(KEEP)[700] += 100
        await vi.advanceTimersByTimeAsync(174.9 * S)
        expect(soldiersHome(run), "no soldier is home when the attack lands at 600 s").toBe(0)
        expect(run.sent("cds")).toHaveLength(4)
    })
})

describe("the switch to bring troops home right after the battle report", () => {
    const off = { options: { stationRecallAfterReport: false } }

    test("off, the report calls nothing home: the troops come home 60 seconds after the landing, as without a report", async () => {
        const run = autoStation(off)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(54.9 * S)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
        expect(run.keys(), "a report came, so the log does not say none came").not.toContain("stationRecallNoReport")
    })

    test("off, an attack called off keeps the troops away 60 seconds after it, and two attacks 60 seconds after the last landing", async () => {
        const cancelled = autoStation(off)
        cancelled.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(560 * S)
        expect(cancelled.sent("cds"), "the troops left at 540 s").toHaveLength(1)
        cancelled.bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        await vi.advanceTimersByTimeAsync(59.9 * S)
        expect(cancelled.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(cancelled.sent("mcm")).toHaveLength(1)

        const two = autoStation(off)
        two.attack({ id: 1, lands: 600 })
        two.attack({ id: 2, lands: 630 })
        await vi.advanceTimersByTimeAsync(605 * S)
        two.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(30 * S)
        two.battleReport({ id: 5002 })
        await vi.advanceTimersByTimeAsync(54.9 * S)
        expect(two.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(two.sent("mcm")).toHaveLength(1)
    })

    test("switched off while the troops are away, the report that comes after calls nothing home", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(601 * S)
        run.set("stationRecallAfterReport", false)
        await vi.advanceTimersByTimeAsync(4 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(54.9 * S)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("switched off between the report and its recall, the recall waits until 60 seconds after the landing", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(1 * S)
        run.set("stationRecallAfterReport", false)
        await vi.advanceTimersByTimeAsync(53.9 * S)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(0.2 * S)
        expect(run.sent("mcm")).toHaveLength(1)
    })

    test("switched on while the troops are away, the report counts, though it came while the switch was off", async () => {
        const before = autoStation(off)
        before.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(601 * S)
        before.set("stationRecallAfterReport", true)
        await vi.advanceTimersByTimeAsync(4 * S)
        before.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(before.sent("mcm")).toHaveLength(1)

        const after = autoStation(off)
        after.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        after.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(after.sent("mcm")).toEqual([])
        after.set("stationRecallAfterReport", true)
        await vi.advanceTimersByTimeAsync(1.9 * S)
        expect(after.sent("mcm"), "after a moment to read the report").toEqual([])
        await vi.advanceTimersByTimeAsync(4.2 * S)
        expect(after.sent("mcm")).toHaveLength(1)
    })

    /**
     * The station has ended in the bot's march list by the recall (a 30 s march), so the recall's reply names no
     * commander. An attack seen after the recall has its troops leave 3 s after their march home ends.
     */
    for (const recallAfterReport of [true, false])
        test(`${recallAfterReport ? "on" : "off"}, a commander called home leads troops out again only once the game frees it, 6 s after its march home ends`, async () => {
            const run = autoStation({ stationMarch: 30, options: { stationRecallAfterReport: recallAfterReport } })
            run.attack({ id: 1, lands: 600 })
            await vi.advanceTimersByTimeAsync(605 * S)
            run.battleReport({ id: 5001 })
            await vi.advanceTimersByTimeAsync(57 * S)
            const [calledAt] = run.sentAt("mcm")
            expect(calledAt, "called home").toBeDefined()
            const home = (calledAt - START) / S + 0.05 + RETURN_MARCH, seen = 662
            run.attack({ id: 2, lands: home + 60 + 3 - seen })
            await vi.advanceTimersByTimeAsync((home + 62.9 - seen) * S)
            expect(run.busySends, "no cds names a commander the game still holds").toEqual([])
            expect(run.sent("cds").map(p => p.LID)).toEqual([1, 1])
            expect(soldiersHome(run), "the troops left before the attack landed").toBe(0)
        })

    test("a movement list that shows the march home without its commander leaves that commander with the march", async () => {
        const run = autoStation({ stationMarch: 30 })
        run.attack({ id: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(605 * S)
        run.battleReport({ id: 5001 })
        await vi.advanceTimersByTimeAsync(10 * S)
        const [calledAt] = run.sentAt("mcm")
        const home = (calledAt - START) / S + 0.05 + RETURN_MARCH, seen = (Date.now() - START) / S
        run.bot.xtHandler.emit("gam", { O: [], M: [{ M: { MID: STATIONED_MID, T: 2, KID: 0, OID: ME, SID: 3, TID: ME, TT: RETURN_MARCH, PT: seen - home + RETURN_MARCH,
            HBW: -1, TA: [1, 100, 200, KEEP], SA: [1, ALLY_X, ALLY_Y, 555] } }] }, 0)
        run.attack({ id: 2, lands: home + 63 - seen })
        await vi.advanceTimersByTimeAsync((home + 62.9 - seen) * S)
        expect(run.busySends).toEqual([])
        expect(run.sent("cds").map(p => p.LID), "the commander is freed with its march and leads the troops out").toEqual([1, 1])
        expect(soldiersHome(run)).toBe(0)
    })

    test("off, a castle of the same name goes unmentioned, as no report calls the troops home", async () => {
        const twins = [[0, KEEP, 1, 100, 200, "Ada's Keep"], [0, 2001, 4, 150, 250, "Twin"], [0, 2002, 4, 160, 260, "Twin"]]
        const on = autoStation({ castles: twins })
        on.attack({ castle: 1, lands: 600 })
        expect(on.keys()).toContain("stationNameShared")
        const off = autoStation({ castles: twins, options: { stationRecallAfterReport: false } })
        off.attack({ castle: 1, lands: 600 })
        expect(off.keys()).not.toContain("stationNameShared")
    })
})

describe("when the game warns of maintenance", () => {
    const MIN = 60 * S
    const ONE_CASTLE = [CASTLES[0]]
    const warned = options => {
        const run = autoStation({ castles: ONE_CASTLE, options: { stationOnMaintenance: true, ...options } })
        run.bot.xtHandler.emit("ssd", {}, 0)
        return run
    }

    test("does nothing while the option is off", async () => {
        const run = autoStation({ castles: ONE_CASTLE })
        run.bot.xtHandler.emit("ssd", {}, 0)
        await vi.advanceTimersByTimeAsync(65 * MIN)
        expect(run.sent("cds")).toEqual([])
    })

    test("stations the troops the set minutes before the shutdown, an hour after the warning, for the set hours", async () => {
        const run = warned({ stationMaintenanceLeadMinutes: 20, stationMaintenanceHours: 8 })
        await vi.advanceTimersByTimeAsync(39 * MIN)
        expect(run.sent("cds")).toEqual([])
        await vi.advanceTimersByTimeAsync(2 * MIN)
        expect(run.sent("cds").map(p => [p.SID, p.WT])).toEqual([[KEEP, 8]])
        expect(run.keys()).toContain("stationMaintenance")
    })

    test("a second warning plans nothing more", async () => {
        const run = warned({ stationMaintenanceLeadMinutes: 20 })
        await vi.advanceTimersByTimeAsync(10 * MIN)
        run.bot.xtHandler.emit("ssd", {}, 0)
        await vi.advanceTimersByTimeAsync(55 * MIN)
        expect(run.sent("cds")).toHaveLength(1)
    })

    test("never opens the gates with rubies, whatever the gate fallback says", async () => {
        const run = autoStation({ castles: ONE_CASTLE, members: [], options: { stationOnMaintenance: true, stationGateFallback: 2 } })
        run.bot.xtHandler.emit("ssd", {}, 0)
        await vi.advanceTimersByTimeAsync(65 * MIN)
        expect(run.sent("mos")).toEqual([])
    })

    test("the troops stay away through the shutdown and after the restart, and the memory says so", async () => {
        const run = warned({ stationMaintenanceLeadMinutes: 20 })
        await vi.advanceTimersByTimeAsync(70 * MIN)
        expect(run.sent("cds")).toHaveLength(1)
        expect(run.sent("mcm")).toEqual([])
        expect(run.memory()).toEqual({ away: [{ kingdom: 0, castle: KEEP, armies: [STATIONED_MID], stayAway: true }] })

        const back = autoStation({ castles: ONE_CASTLE, memory: run.memory(), away: [{ id: STATIONED_MID }], options: { stationOnMaintenance: true } })
        await vi.advanceTimersByTimeAsync(30 * MIN)
        expect(back.sent("mcm")).toEqual([])
    })

    test("with Call the troops home once the game is back, the restart calls them home 60 seconds after it", async () => {
        const run = warned({ stationMaintenanceLeadMinutes: 20 })
        await vi.advanceTimersByTimeAsync(70 * MIN)
        expect(run.sent("mcm")).toEqual([])

        const back = autoStation({ castles: ONE_CASTLE, memory: run.memory(), away: [{ id: STATIONED_MID }], options: { stationOnMaintenance: true, stationMaintenanceRecall: true } })
        await vi.advanceTimersByTimeAsync(59 * S)
        expect(back.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(back.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
    })
})

describe("after the bot restarts", () => {
    const stoppedWhileStationed = async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(570 * S)
        expect(run.sent("cds")).toHaveLength(1)
        return run.memory()
    }

    test("the troops still stationed are called home 60 seconds after the restart", async () => {
        const memory = await stoppedWhileStationed()
        const run = autoStation({ memory, away: [{ id: STATIONED_MID }] })
        await vi.advanceTimersByTimeAsync(59 * S)
        expect(run.sent("gam"), "the bot asks which marches are still out").toHaveLength(1)
        expect(run.sent("mcm")).toEqual([])
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
        await vi.advanceTimersByTimeAsync(600 * S)
        expect(run.sent("mcm"), "once").toHaveLength(1)
    })

    test("troops the game no longer lists as stationed are not called home", async () => {
        const memory = await stoppedWhileStationed()
        const run = autoStation({ memory })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(run.sent("mcm")).toEqual([])
    })

    test("an attack on the castle seen after the restart keeps the troops away until it has landed and its report came", async () => {
        const memory = await stoppedWhileStationed()
        const run = autoStation({ memory, away: [{ id: STATIONED_MID }], inventory: {} })
        run.attack({ id: 43, lands: 200 })
        await vi.advanceTimersByTimeAsync(205 * S)
        expect(run.sent("mcm")).toEqual([])
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
        expect(run.sent("cds"), "nothing was home to leave").toEqual([])
    })

    test("a restart whose movement list never comes keeps the stations in memory, and the next restart calls them home", async () => {
        const memory = await stoppedWhileStationed()
        const run = autoStation({ memory, away: [{ id: STATIONED_MID }], replies: { gam: "silent" } })
        await vi.advanceTimersByTimeAsync(600 * S)
        expect(run.sent("gam")).toHaveLength(1)
        expect(run.memory()).toEqual(memory)
        const next = autoStation({ memory: run.memory(), away: [{ id: STATIONED_MID }] })
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(next.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
    })

    test("an army whose recall is refused twice stays in memory, and the next restart calls it home", async () => {
        const run = autoStation({ replies: { mcm: 114 } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(900 * S)
        expect(run.sent("mcm")).toHaveLength(2)
        expect(run.memory()).toEqual({ away: [{ kingdom: 0, castle: KEEP, armies: [STATIONED_MID] }] })
        const next = autoStation({ memory: run.memory(), away: [{ id: STATIONED_MID }] })
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(next.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
    })

    test("an army whose recall got no answer stays in memory, is not called again in that run, and only a restart that still lists its station calls it", async () => {
        const run = autoStation({ replies: { mcm: "silent" } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(1200 * S)
        expect(run.sent("mcm"), "it may have gone through").toHaveLength(1)
        expect(run.memory()).toEqual({ away: [{ kingdom: 0, castle: KEEP, armies: [STATIONED_MID] }] })
        const turnedHome = autoStation({ memory: run.memory() })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(turnedHome.sent("mcm"), "the game lists no station: the recall went through").toEqual([])
    })

    test("an attack the login lists before the plugin starts still finds the troops from before the restart", async () => {
        const memory = await stoppedWhileStationed()
        const run = autoStation({ memory, away: [{ id: STATIONED_MID }], inventory: {}, loaded: false })
        run.attack({ id: 43, lands: 200 })
        run.load()
        await vi.advanceTimersByTimeAsync(205 * S)
        run.battleReport()
        await vi.advanceTimersByTimeAsync(15 * S)
        expect(run.sent("mcm")).toEqual([stationFrames.recall_mcm.payload])
    })
})

describe("the gates", () => {
    const onlyRamsHome = { inventory: { [RAM]: 50 } }
    const sixHours = { stationGateFallback: 1 }
    /** The castle's attack lands at 600 s, so Auto Station decides at 540 s. */
    const strandedRun = (setup = {}, march = { lands: 900 }) => {
        const run = autoStation({ ...onlyRamsHome, ...setup, options: { ...sixHours, ...setup.options } })
        run.ownMarch(march)
        run.attack({ lands: 600 })
        return run
    }

    test("stay shut by default, even when the troops can't be home in time", async () => {
        const run = autoStation(onlyRamsHome)
        run.ownMarch({ lands: 900 })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
    })

    test("stay shut while troops are home, though no alliance castle takes them", async () => {
        const run = autoStation({ members: [], options: sixHours })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsHome")
        expect(run.notices.at(-1).data.outcome).toBe("unprotected")
    })

    test("stay shut while troops are home, though every alliance castle refused them", async () => {
        const run = autoStation({ options: { stationGateFallback: 2, stationGateMaxRubies: 1000 }, replies: { cds: () => 131 } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
    })

    test("stay shut while troops the reserve keeps are home, and while the castle keeps only defenders", async () => {
        const reserve = autoStation({ inventory: { [ARCHER]: 5 }, options: { ...sixHours, stationReserve: [{ castle: { kingdom: 0, id: KEEP }, troop: ARCHER, stationKeep: 5 }] } })
        reserve.ownMarch({ lands: 900 })
        reserve.attack({ lands: 600 })
        const defenders = autoStation({ inventory: { [PIKE]: 40 }, options: { ...sixHours, stationTroops: 1 } })
        defenders.ownMarch({ lands: 900 })
        defenders.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect([...reserve.sent("mos"), ...defenders.sent("mos")]).toEqual([])
    })

    test("open for 6 hours as the fixture `mos`, before the landing, when the troops are on an attack that lands after it", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toEqual([{ ...gateFrames.open_6h.payload, CID: KEEP }])
        expect(run.sentAt("mos")[0]).toBeLessThan(1_800_000_000_000 + 600 * S)
        expect(run.notices.at(-1).data).toMatchObject({ castle: "Ada's Keep", outcome: "gates_opened", rubies: 450 })
        expect(run.status()).toMatchObject({ reasonKey: "statusStationGated", params: { castle: "Ada's Keep" } })
        await vi.advanceTimersByTimeAsync(200 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.sent("mcm"), "open gates leave nothing to recall").toEqual([])
    })

    test("once paid for, tell Recruit and Heal to put no soldier into the castle until the attack is over", async () => {
        const run = strandedRun()
        const { gatesPaidFor } = require(path.join(repo, "openGate.js"))
        const keep = () => require(path.join(repo, "protocols.js")).castles.find(castle => castle.id == KEEP)
        await vi.advanceTimersByTimeAsync(539 * S)
        expect(gatesPaidFor(keep()), "not paid for yet").toBe(false)
        await vi.advanceTimersByTimeAsync(6 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(gatesPaidFor(keep())).toBe(true)
        await vi.advanceTimersByTimeAsync(70 * S)
        expect(gatesPaidFor(keep()), "the attack landed").toBe(false)

        const dry = strandedRun({ options: { stationDryRun: true } })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(dry.keys()).toContain("dryRunMos")
        expect(require(path.join(repo, "openGate.js")).gatesPaidFor(keep()), "Log only pays nothing").toBe(false)
    })

    test("count as paid for after a `mos` that went out, though Log only was switched on before the game answered", async () => {
        const run = strandedRun({ replies: { mosBody: body => {
            run.bot.botConfig.plugins.autoStation.stationDryRun = true
            return body
        } } })
        const { gatesPaidFor } = require(path.join(repo, "openGate.js"))
        const keep = () => require(path.join(repo, "protocols.js")).castles.find(castle => castle.id == KEEP)
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(gatesPaidFor(keep())).toBe(true)
    })

    test("count as paid for before a plugin waiting for the castle during the join gets into it", async () => {
        const run = strandedRun()
        const { setCastle } = require(path.join(repo, "protocols.js"))
        const { gatesPaidFor } = require(path.join(repo, "openGate.js"))
        const keep = () => require(path.join(repo, "protocols.js")).castles.find(castle => castle.id == KEEP)
        let paidWhenIn
        run.bot.xtHandler.once("jaa", () => setCastle(keep(), async () => { paidWhenIn = gatesPaidFor(keep()) }))
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.sent("jca"), "the waiting plugin got in without another join").toHaveLength(1)
        expect(paidWhenIn).toBe(true)
    })

    test("open for 12 hours when the player chose that", async () => {
        const run = strandedRun({ options: { stationGateFallback: 2, stationGateMaxRubies: 1000 } })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toEqual([{ ...gateFrames.open_12h.payload, CID: KEEP }])
    })

    test("open when the troops are on their way home and arrive after the landing", async () => {
        const run = strandedRun({}, { home: true, lands: 601 })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
    })

    test("stay shut when the troops on their way home arrive before the landing", async () => {
        const run = strandedRun({}, { home: true, lands: 599 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when the troops' attack lands before the castle's, since the game hasn't said how long their way back takes", async () => {
        const run = strandedRun({}, { lands: 590 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when one army is back too late but another arrives in time", async () => {
        const run = strandedRun()
        run.ownMarch({ id: 901, home: true, lands: 300 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
    })

    test("stay shut when the castle has no soldiers home and none away", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        run.ownMarch({ lands: 900, soldiers: {} })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateNoneAway")
    })

    test("stay shut when a kingdom transfer brings soldiers into the castle before the landing", async () => {
        const run = strandedRun()
        run.bot.xtHandler.emit("kpi", { UT: [{ KID: 0, RS: 570, I: [[ARCHER, 500]] }] }, 0)
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("open when the kingdom transfer lands after the attack, or carries no soldiers", async () => {
        for (const [label, transfer] of Object.entries({ late: { RS: 650, I: [[ARCHER, 500]] }, tools: { RS: 570, I: [[RAM, 50]] } })) {
            const run = strandedRun()
            run.bot.xtHandler.emit("kpi", { UT: [{ KID: 0, ...transfer }] }, 0)
            await vi.advanceTimersByTimeAsync(545 * S)
            expect(run.sent("mos"), label).toHaveLength(1)
        }
    })

    test("stay shut when Troop transfer may skip a kingdom transfer that would land after the attack", async () => {
        const rule = { toKingdom: 0, fromKingdom: 1, troop: ARCHER, below: 100, upTo: 500 }
        const cases = {
            "it skips transfers into this kingdom": [{ state: true, useTimeSkips: true, troopRules: [rule] }, 0],
            "it spends no skips": [{ state: true, troopRules: [rule] }, 1],
            "it only logs its transfers": [{ state: true, useTimeSkips: true, dryRunTransfers: true, troopRules: [rule] }, 1],
            "it skips only transfers into another kingdom": [{ state: true, useTimeSkips: true, troopRules: [{ ...rule, toKingdom: 1 }] }, 1],
        }
        for (const [label, [options, paid]] of Object.entries(cases)) {
            const run = strandedRun()
            run.bot.botConfig.plugins.troopTransfer = options
            run.bot.xtHandler.emit("kpi", { UT: [{ KID: 0, RS: 650, I: [[ARCHER, 500]] }] }, 0)
            await vi.advanceTimersByTimeAsync(545 * S)
            expect(run.sent("mos"), label).toHaveLength(paid)
        }
    })

    test("stay shut when the barracks finish soldiers before the landing", async () => {
        const run = strandedRun()
        run.join({ barracks: { LID: 0, PS: { WID: ARCHER, TUA: 100, RCT: 570 }, QS: [] } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when the hospital finishes healing soldiers before the landing", async () => {
        const run = strandedRun()
        run.join({ hospital: { LID: 2, PIDL: [[ARCHER, 40, 570, 1, 0, 77], [-1]] } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when the bot's own recruit order, given after the castle was joined, finishes soldiers before the landing", async () => {
        const run = strandedRun()
        run.join()
        const { spl } = dailyFrames.bup_1.reply.payload
        run.order("bup", { ...spl, PS: { ...spl.PS, RCT: 570, ICT: 570 }, TCT: 570 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.sent("jca"), "the reply's list shows it, so the castle isn't joined again").toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when the bot's own heal, given after the castle was joined, heals soldiers before the landing", async () => {
        const run = strandedRun()
        run.join()
        run.order("hru", { LID: 2, PIDL: [[ARCHER, 40, 570, 1, 0, 77], [-1]] })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("open when the barracks and the hospital finish only after the landing", async () => {
        const run = strandedRun()
        run.join({ barracks: { LID: 0, PS: { WID: ARCHER, TUA: 100, RCT: 650 }, QS: [] }, hospital: { LID: 2, PIDL: [[ARCHER, 40, 700, 1, 0, 77], [-2]] } })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
    })

    /** A hospital healing 40 archers until 620 s and a barracks making 100 until 650 s, both after the landing at 600 s. */
    const healing = { LID: 2, PIDL: [[ARCHER, 40, 620, 1, 0, 77], [-1]] }
    const making = { LID: 0, PS: { WID: ARCHER, TUA: 100, RCT: 650, PID: 5 }, QS: [] }
    const keep = { kingdom: 0, id: KEEP }
    /** Our open help request of `type` (2 healing, 6 recruiting) for `castle`, as the game lists it. */
    const helpRequest = (run, type, { castle = KEEP, helpers = 0 } = {}) =>
        run.bot.xtHandler.emit("ahh", { LID: 5, PID: ME, TID: type, P: helpers, AC: 0, OP: { AID: castle }, RT: 3600 }, 0)
    const healAsksHelp = (run, castle = keep, more = {}) =>
        run.bot.botConfig.plugins.healTroops = { state: true, askAllianceHelp: true, healCastles: [{ castle, healAmount: 500 }], ...more }
    const recruitAsksHelp = (run, castle = keep) =>
        run.bot.botConfig.plugins.recruitTools = { state: true, askAllianceHelp: true, troopTargets: [{ castle, troop: ARCHER, stock: 1000, batch: 100 }] }
    const helpRun = ({ barracks = IDLE_BARRACKS, hospital = IDLE_HOSPITAL, ...setup } = {}) => {
        const run = strandedRun({ queues: false, ...setup })
        run.lists.set(0, { barracks, hospital, at: Date.now() })
        return run
    }

    test("stay shut when alliance help may finish a healing batch or the barracks' soldiers before the landing", async () => {
        const cases = {
            "a heal request of ours is open": [{ hospital: healing }, run => helpRequest(run, 2)],
            "Heal troops asks help for this castle": [{ hospital: healing }, run => healAsksHelp(run)],
            "a recruit request of ours is open": [{ barracks: making }, run => helpRequest(run, 6)],
            "Recruit and tools asks help for this castle": [{ barracks: making }, run => recruitAsksHelp(run)],
        }
        for (const [label, [lists, setUp]] of Object.entries(cases)) {
            const run = helpRun(lists)
            setUp(run)
            await vi.advanceTimersByTimeAsync(700 * S)
            expect(run.sent("jca"), label).toHaveLength(1)
            expect(run.sent("mos"), label).toEqual([])
            expect(run.keys(), label).toContain("stationGateTroopsMayBeHome")
        }
    })

    test("open when no help can reach the batches finishing after the landing", async () => {
        const cases = {
            "the request is another castle's": [{ hospital: healing }, run => helpRequest(run, 2, { castle: OUTPOST })],
            "the request is for the barracks, not the hospital": [{ hospital: healing }, run => helpRequest(run, 6)],
            "Heal troops asks help only for another castle": [{ hospital: healing }, run => healAsksHelp(run, { kingdom: 0, id: OUTPOST })],
            "Heal troops only logs its orders": [{ hospital: healing }, run => healAsksHelp(run, keep, { dryRunOrders: true })],
            "Heal troops is off": [{ hospital: healing }, run => healAsksHelp(run, keep, { state: false })],
            "the account has no alliance": [{ hospital: healing, alliance: -1 }, run => healAsksHelp(run)],
        }
        for (const [label, [lists, setUp]] of Object.entries(cases)) {
            const run = helpRun(lists)
            setUp(run)
            await vi.advanceTimersByTimeAsync(545 * S)
            expect(run.sent("mos"), label).toHaveLength(1)
        }
    })

    test("stay shut when the castle's join leaves out its hospital list or shows a barracks list the bot can't read", async () => {
        const cases = {
            noHospital: run => run.join({ hospital: null }),
            unreadable: run => run.join({ barracks: { LID: 0, PS: { WID: ARCHER }, QS: [] } }),
        }
        for (const [label, setUp] of Object.entries(cases)) {
            const run = strandedRun({ queues: false })
            setUp(run)
            await vi.advanceTimersByTimeAsync(700 * S)
            expect(run.sent("mos"), label).toEqual([])
            expect(run.keys(), label).toContain("stationGateQueueUnknown")
        }
    })

    test("open after an spl made the castle's lists old: the bot joins the castle once, reads the castle list 1.5 to 3 seconds later and pays", async () => {
        const run = strandedRun()
        run.bot.xtHandler.emit("spl", { LID: 0, PS: {}, QS: [], RM: 0, TCT: 0 }, 0)
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("jca")).toEqual([{ CID: KEEP, KID: 0 }])
        expect(run.sent("mos")).toHaveLength(1)
        const [joinedAt, listedAt, paidAt] = ["jca", "dcl", "mos"].map(cmd => run.sentAt(cmd)[0])
        expect(listedAt - joinedAt).toBeGreaterThanOrEqual(1.5 * S)
        expect(listedAt - joinedAt).toBeLessThanOrEqual(3.1 * S)
        expect(paidAt).toBeGreaterThan(listedAt)
        expect(paidAt).toBeLessThan(START + 595 * S)
    })

    test("open for a castle the bot was never in, once its join shows nothing finishing before the landing", async () => {
        const run = strandedRun({ queues: false })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("jca")).toEqual([{ CID: KEEP, KID: 0 }])
        expect(run.sent("mos")).toHaveLength(1)
    })

    test("join the castle again before paying, even when the player is in it already", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(500 * S)
        run.join()
        run.bot.xtHandler.emit("spl", { LID: 2, PIDL: [[-1], [-1]] }, 0)
        await vi.advanceTimersByTimeAsync(45 * S)
        expect(run.sent("jca")).toHaveLength(1)
        expect(run.sent("mos")).toHaveLength(1)
    })

    test("stay shut when the join before paying shows soldiers finishing before the landing", async () => {
        const run = strandedRun({ queues: false })
        run.lists.set(0, { barracks: { LID: 0, PS: { WID: ARCHER, TUA: 100, RCT: 570 }, QS: [] }, hospital: IDLE_HOSPITAL, at: Date.now() })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("jca")).toHaveLength(1)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("stay shut when the castle can't be joined to read its lists", async () => {
        for (const jca of ["silent", 21]) {
            const run = strandedRun({ queues: false, replies: { jca } })
            await vi.advanceTimersByTimeAsync(700 * S)
            expect(run.sent("jca"), String(jca)).toHaveLength(1)
            expect(run.sent("mos"), String(jca)).toEqual([])
            expect(run.keys(), String(jca)).toContain("stationGateNoJoin")
        }
    })

    test("a castle without barracks or a hospital needs neither list", async () => {
        const run = strandedRun({ queues: false })
        const keep = require(path.join(repo, "protocols.js")).castles.find(castle => castle.id == KEEP)
        Object.assign(keep, { hasBarracks: false, hasHospital: false })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
    })

    test("stay shut when a march of ours landing after the attack carries a unit the items file doesn't know", async () => {
        const run = strandedRun()
        run.ownMarch({ id: 901, lands: 900, soldiers: { 999: 50 } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("soldiers coming from another of our castles are not this castle's soldiers away or on the road", async () => {
        const [KID, cid, areaType, x, y, name] = CASTLES[0]
        const [, from, fromType, fromX, fromY, fromName] = CASTLES[1]
        const fromOutpost = run => run.bot.xtHandler.emit("gam", {
            O: [{ OID: ME, N: "Ada", AID: ALLIANCE }],
            M: [{
                M: { MID: 905, T: 1, KID, OID: ME, SID: ME, TID: ME, TT: 900, PT: 0, HBW: -1, TA: [areaType, x, y, cid, 0, 0, 0, 0, 0, 0, name], SA: [fromType, fromX, fromY, from, 0, 0, 0, 0, 0, 0, fromName] },
                A: [[ARCHER, 300]],
            }],
        }, 0)
        const hidden = strandedRun()
        hidden.listed.travelingUnits = { [ARCHER]: 300 }
        fromOutpost(hidden)
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(hidden.sent("mos"), "200 of the Keep's own soldiers are on a march the bot doesn't see").toEqual([])
        expect(hidden.keys()).toContain("stationGateTroopsMayBeHome")

        const none = autoStation({ ...onlyRamsHome, options: sixHours })
        fromOutpost(none)
        none.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(none.sent("mos"), "none of the Keep's own soldiers are away").toEqual([])
        expect(none.keys()).toContain("stationGateNoneAway")
    })

    test("stay shut when the castle list shows more of its soldiers on the road than the marches the bot sees carry", async () => {
        const run = strandedRun()
        run.listed.travelingUnits = { [ARCHER]: 300 }
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")

        const seen = strandedRun()
        seen.listed.travelingUnits = { [ARCHER]: 100, [RAM]: 10 }
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(seen.sent("mos"), "the soldiers on the road are the march's").toHaveLength(1)
    })

    test("an ally's station on its way to an empty castle is not the castle's troops away", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        const [KID, cid, areaType, x, y, name] = CASTLES[0]
        run.bot.xtHandler.emit("gam", {
            O: [{ OID: 3, N: "Ally", AID: ALLIANCE }, { OID: ME, N: "Ada", AID: ALLIANCE }],
            M: [{ M: { MID: 950, T: 1, KID, OID: 3, SID: 3, TID: ME, TT: 900, PT: 0, HBW: -1, TA: [areaType, x, y, cid, 0, 0, 0, 0, 0, 0, name], SA: [1, 500, 500, 77] }, A: [[ARCHER, 100]] }],
        }, 0)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateNoneAway")
    })

    test("a unit the items file doesn't know counts as a soldier at home", async () => {
        const run = strandedRun({ inventory: { [RAM]: 50, 999: 500 } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsHome")
    })

    test("a march home with units the items file doesn't know, landing before the attack, keeps the gates shut", async () => {
        const run = strandedRun()
        run.ownMarch({ id: 901, home: true, lands: 580, soldiers: { 999: 500 } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsMayBeHome")
    })

    test("a march the game lists again on its way home keeps its new arrival, so it still keeps the gates shut", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        run.ownMarch({ id: 900, lands: 100 })
        run.ownMarch({ id: 902, lands: 900 })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(100 * S)
        run.ownMarch({ id: 900, home: true, lands: 490 })
        await vi.advanceTimersByTimeAsync(200 * S)
        run.bot.xtHandler.emit("dcl", run.castleList(), 0)
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(run.sent("mos")).toEqual([])
    })

    test("two castles' gates open one after the other, so a refusal is never taken as the other castle's answer", async () => {
        let mosSent = 0
        const run = autoStation({ ...onlyRamsHome, options: sixHours, replies: { get mos() { return mosSent++ == 0 ? 2 : 0 } } })
        run.ownMarch({ lands: 900 })
        run.ownMarch({ id: 901, castle: 1, lands: 900 })
        run.attack({ id: 42, castle: 0, lands: 600 })
        run.attack({ id: 43, castle: 1, lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toHaveLength(2)
        expect(run.logs.filter(([key]) => key.startsWith("stationGateRefused") || key == "stationGateOpened"))
            .toEqual([["stationGateRefused", "INVALID_PARAMETER_VALUE"], ["stationGateOpened", 450]])
        expect(run.notices.filter(n => n.kind == "station_result").map(n => n.data.outcome)).toEqual(["gates_opened"])
    })

    test("a game that asks to confirm the rubies gets the price back, and the gates open for it", async () => {
        let asked = 0
        const run = strandedRun({ options: sixHours, replies: {
            get mos() { return asked++ == 0 ? 440 : 0 },
            mosBody: body => asked == 1 ? { CID: KEEP, KID: 0, CD: 0, CC2T: 450 } : body,
        } })
        await vi.advanceTimersByTimeAsync(600 * S)
        const [first, second, ...more] = run.sent("mos")
        expect(second).toEqual({ cmdID: "mos", ...first, CC2T: 450 })
        expect(more).toEqual([])
        expect(run.keys()).toContain("stationGateOpened")
    })

    test("a price above the one the bot worked out is not confirmed, and the gates stay shut", async () => {
        const run = strandedRun({ options: sixHours, replies: { mos: 440, mosBody: () => ({ CID: KEEP, KID: 0, CD: 0, CC2T: 460 }) } })
        await vi.advanceTimersByTimeAsync(600 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.logs).toContainEqual(["stationGateRefused", "C2_CONFIRMATION_REQUIRED"])
    })

    test("only another castle's troops being away opens nothing here", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        run.ownMarch({ castle: 1, lands: 900 })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
    })

    test("read the castle list just before paying, and stay shut when it shows troops home", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(539 * S)
        run.stock.get(KEEP)[ARCHER] = 100
        await vi.advanceTimersByTimeAsync(6 * S)
        expect(run.sent("dcl")).toHaveLength(1)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTroopsHome")
    })

    test("stay shut when that castle list leaves the castle out", async () => {
        const withoutKeep = list => ({ C: list.C.map(kingdom => ({ ...kingdom, AI: kingdom.AI.filter(castle => castle.AID != KEEP) })) })
        const run = strandedRun({ replies: { dcl: withoutKeep } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("dcl")).toHaveLength(1)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateNoCastleList")
    })

    test("the status report sent after an opening carries the new count and the next, higher price", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.snapshots.at(-1).castles.find(castle => castle.id == KEEP).openGate).toEqual({ count: 1, sixHours: 1110, twelveHours: 1720 })
    })

    test("stay shut when that castle list doesn't come", async () => {
        const run = strandedRun({ replies: { dcl: "silent" } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateNoCastleList")
    })

    test("charge what the client's formula says for the open-gate count in that castle list", async () => {
        for (const row of costTables.openGate_before_discounts) {
            const run = strandedRun({ openGateCount: 0, options: { stationGateMaxRubies: 60_000 } })
            run.listed.openGateCount = row.openGateCounter_OGC
            await vi.advanceTimersByTimeAsync(545 * S)
            expect(run.notices.at(-1).data.rubies, `OGC ${row.openGateCounter_OGC}`).toBe(row.CD0_6h_rubies)
        }
    })

    test("stay shut when one opening costs more than the cap, and the log and the owner's notice name the cost", async () => {
        const run = strandedRun({ openGateCount: 2, options: { stationGateMaxRubies: 2000 } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.logs.find(([key]) => key == "stationGateOverCap")).toEqual(["stationGateOverCap", 2090])
        expect(run.notices.at(-1).data).toMatchObject({ castle: "Ada's Keep", outcome: "gates_over_cap", rubies: 2090 })
    })

    test("stay shut without the rubies to pay, and tell the owner what it would cost", async () => {
        const run = strandedRun({ rubies: 449 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateNoRubies")
        expect(run.notices.at(-1).data).toMatchObject({ castle: "Ada's Keep", outcome: "gates_no_rubies", rubies: 450 })
    })

    test("a `mos` the game accepts without saying how long the gates are open is reported as uncertain and never paid for again in that time", async () => {
        const run = strandedRun({ replies: { mosBody: ({ RPT, ...body }) => body } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.keys()).toContain("stationGateUnsure")
        expect(run.notices.at(-1).data).toMatchObject({ castle: "Ada's Keep", outcome: "gates_unsure", rubies: 450 })
        run.ownMarch({ id: 902, lands: 3 * 3600 })
        run.attack({ id: 43, lands: 3600 })
        await vi.advanceTimersByTimeAsync(3700 * S)
        expect(run.sent("mos"), "6 hours have not passed").toHaveLength(1)
        expect(run.keys()).toContain("stationGateMayBeOpen")
    })

    test("a `mos` the game never answers is reported as uncertain, since it may have charged, and never paid for again in that time", async () => {
        const run = strandedRun({ replies: { mos: "silent" } })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.keys()).toContain("stationGateNoAnswer")
        expect(run.notices.filter(n => n.kind == "station_result").map(n => n.data)).toEqual([expect.objectContaining({ castle: "Ada's Keep", outcome: "gates_unsure", rubies: 450 })])
        run.ownMarch({ id: 902, lands: 3 * 3600 })
        run.attack({ id: 43, lands: 3600 })
        await vi.advanceTimersByTimeAsync(3700 * S)
        expect(run.sent("mos"), "6 hours have not passed").toHaveLength(1)
        expect(run.keys()).toContain("stationGateMayBeOpen")
    })

    test("stay shut when the castle's open-gate count is unknown, since the cost can't be checked", async () => {
        const run = strandedRun({ openGateCount: null })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateCountUnknown")
    })

    test("are not bought again while the castle list says they are open past the landing", async () => {
        const run = strandedRun({ openGateSeconds: 3600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateAlreadyOpen")

        const closing = strandedRun({ openGateSeconds: 30 })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(closing.sent("mos"), "gates that shut before the landing are opened again").toHaveLength(1)
    })

    test("are not bought again for the next attack while the opening paid for still lasts", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toHaveLength(1)
        run.ownMarch({ id: 902, lands: 3 * 3600 })
        run.attack({ id: 43, lands: 3600 })
        await vi.advanceTimersByTimeAsync(3700 * S)
        expect(run.sent("mos")).toHaveLength(1)
        expect(run.keys()).toContain("stationGateAlreadyOpen")
    })

    test("are never opened in the last 5 seconds before the landing", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        run.ownMarch({ lands: 900 })
        run.attack({ lands: 9 })
        await vi.advanceTimersByTimeAsync(20 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateTooLate")
    })

    test("an attack called off while the castle list is read opens no gates", async () => {
        const run = strandedRun()
        await vi.advanceTimersByTimeAsync(540 * S)
        while (run.sent("dcl").length == 0)
            await vi.advanceTimersByTimeAsync(10)
        expect(run.sent("dcl")).toHaveLength(1)
        run.bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        await vi.advanceTimersByTimeAsync(100 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.notices.map(n => n.kind)).toEqual(["incoming_attack"])
    })

    test("a station the game never answers is not retried and opens no gates when the castle list is not answered either", async () => {
        const run = autoStation({ options: sixHours, members: [ALLY, member(11, "Far", 10 * 3600, [[0, 601, 400, 400, 1]])], replies: { cds: () => "silent", dcl: "silent" } })
        run.attack()
        await vi.advanceTimersByTimeAsync(645 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(run.sent("mos")).toEqual([])
        expect(run.sent("dcl")).toHaveLength(1)
        expect(run.notices.at(-1).data.outcome).toBe("unprotected")
        expect(run.commander.takeFreeCommander("1"), "the commander may have left with the troops").toBeUndefined()
    })

    test("are never opened in Berimond", async () => {
        const run = autoStation({ ...onlyRamsHome, options: sixHours })
        run.ownMarch({ castle: 2, lands: 900 })
        run.attack({ castle: 2, lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("mos")).toEqual([])
        expect(run.keys()).toContain("stationGateBerimond")
    })
})

describe("dry run", () => {
    test("logs the station, the recall and the gates it would send and sends none of them", async () => {
        const run = autoStation({ options: { stationDryRun: true, stationGateFallback: 1 } })
        run.attack({ id: 1, castle: 0 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect([...run.sent("cds"), ...run.sent("mcm"), ...run.sent("mos")]).toEqual([])
        const dry = run.logs.filter(([key]) => key.startsWith("dryRun"))
        expect(dry.map(([key]) => key)).toEqual(["dryRunCds", "dryRunMcm"])
        expect(JSON.parse(dry[0][1])).toEqual(stationFrames.station_cds.payload)
        expect(run.commander.takeFreeCommander("1")?.lordID, "a dry run hands its commander back").toBe(1)

        const gates = autoStation({ inventory: { [RAM]: 50 }, options: { stationDryRun: true, stationGateFallback: 1 } })
        gates.ownMarch({ lands: 900 })
        gates.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect([...gates.sent("dcl"), ...gates.sent("mos")], "a dry run asks not even for the castle list").toEqual([])
        expect(gates.logs.find(([key]) => key == "dryRunMos")?.[1]).toBe(JSON.stringify({ ...gateFrames.open_6h.payload, CID: KEEP }))
    })
})

describe("the live map's feed", () => {
    const feed = (run, kind) => run.actions.filter(action => action.kind == kind).map(({ nextLogIndex, ...action }) => ({ ...action, line: run.logs[nextLogIndex]?.[0] }))
    const at = expect.any(Number)

    test("hears of a station once the game confirms it, with the castle and where the troops went, just before its log line", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(feed(run, "stationed")).toEqual([{
            kind: "stationed", tag: "autoStation", at, dryRun: false, castle: "Ada's Keep", destination: `Ally (${ALLY_X}:${ALLY_Y})`, line: "stationSent",
        }])
    })

    test("hears of a recall the game accepted, and of none it refused", async () => {
        const run = autoStation()
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(run, "recalled")).toEqual([{ kind: "recalled", tag: "autoStation", at, dryRun: false, castle: "Ada's Keep", line: "stationRecalled" }])

        const refused = autoStation({ replies: { mcm: 2 } })
        refused.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(refused, "recalled")).toEqual([])
    })

    test("hears of gates bought with the rubies they cost, and of none the game refused", async () => {
        const run = autoStation({ inventory: { [RAM]: 50 }, options: { stationGateFallback: 1 } })
        run.ownMarch({ lands: 900 })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(run, "gatesBought")).toEqual([{ kind: "gatesBought", tag: "autoStation", at, dryRun: false, castle: "Ada's Keep", rubies: 450, line: "stationGateOpened" }])

        const refused = autoStation({ inventory: { [RAM]: 50 }, options: { stationGateFallback: 1 }, replies: { mos: 2 } })
        refused.ownMarch({ lands: 900 })
        refused.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(refused, "gatesBought")).toEqual([])
    })

    test("a dry run's station, recall and gates are marked as only logged", async () => {
        const run = autoStation({ options: { stationDryRun: true } })
        run.attack({ id: 1, castle: 0 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(run, "stationed").map(({ dryRun, line }) => [dryRun, line])).toEqual([[true, "stationSent"]])
        expect(feed(run, "recalled").map(({ dryRun, line }) => [dryRun, line])).toEqual([[true, "dryRunMcm"]])

        const gates = autoStation({ inventory: { [RAM]: 50 }, options: { stationDryRun: true, stationGateFallback: 1 } })
        gates.ownMarch({ lands: 900 })
        gates.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(feed(gates, "gatesBought").map(({ dryRun, rubies, line }) => [dryRun, rubies, line])).toEqual([[true, 450, "dryRunMos"]])
    })
})

describe("its status line", () => {
    test("counts the watched castles, then says when the troops leave, that they are away and when they come home", async () => {
        const { attack, status, reports } = autoStation()
        expect(status()).toMatchObject({ state: "running", reasonKey: "statusStationWatching", params: { count: 3 } })

        attack({ lands: 600 })
        expect(status()).toMatchObject({ reasonKey: "statusStationThreat", params: { castle: "Ada's Keep", at: new Date(1_800_000_000_000 + 540 * S).toISOString() } })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(reports.map(r => r.reasonKey)).toContain("statusStationEvacuating")
        expect(status()).toMatchObject({ reasonKey: "statusStationed", params: { castle: "Ada's Keep" } })
        await vi.advanceTimersByTimeAsync(60 * S)
        expect(status()).toMatchObject({ reasonKey: "statusStationRecalling", params: { at: new Date(1_800_000_000_000 + 660 * S).toISOString() } })
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(status()).toMatchObject({ reasonKey: "statusStationWatching" })
    })

    test("says when an attacked castle has no troops to move, and tells the owner nothing about a station", async () => {
        const { attack, status, sent, notices } = autoStation({ inventory: { [RAM]: 50 } })
        attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(status()).toMatchObject({ reasonKey: "statusStationEmpty", params: { castle: "Ada's Keep" } })
        expect(sent("cds")).toEqual([])
        expect(notices.map(n => n.kind)).toEqual(["incoming_attack"])
    })

    test("says when nothing could protect the troops", async () => {
        const { attack, status } = autoStation({ members: [] })
        attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusStationUnprotected", params: { castle: "Ada's Keep" } })
    })
})

describe("its plan for the live map", () => {
    const keep = { kingdom: 0, castleId: KEEP, name: "Ada's Keep", x: 100, y: 200 }

    test("reports each threatened castle with when the attack lands, when the troops leave and when they come home", async () => {
        const { attack, plans } = autoStation()
        expect(plans.at(-1)).toEqual({ dryRun: false, threats: [] })

        attack({ lands: 600 })
        expect(plans.at(-1)).toEqual({ dryRun: false, threats: [{ ...keep, phase: "threatened", attacks: 1,
            landsAt: 1_800_000_000_000 + 600 * S, leavesAt: 1_800_000_000_000 + 540 * S, recallAt: null, troopsLeftHome: false }] })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(plans.at(-1).threats).toMatchObject([{ phase: "stationed", attacks: 1 }])
        await vi.advanceTimersByTimeAsync(60 * S)
        expect(plans.at(-1).threats).toMatchObject([{ phase: "stationed", attacks: 0, landsAt: null, recallAt: 1_800_000_000_000 + 660 * S }])
        await vi.advanceTimersByTimeAsync(61 * S)
        expect(plans.at(-1)).toEqual({ dryRun: false, threats: [] })
    })

    test("says when the player's dry run is on, and sends no report that says nothing new", async () => {
        const { attack, plans } = autoStation({ options: { stationDryRun: true } })
        attack({ lands: 600 })
        const sent = plans.length
        attack({ lands: 600 })
        expect(plans.length).toBe(sent)
        expect(plans.at(-1)).toMatchObject({ dryRun: true, threats: [{ phase: "threatened" }] })
    })
})

describe("first claim on commanders", () => {
    const marchOut = (run, lordID) => run.commander.movementEvents.emit("outgoing", { lord: { lordID }, owner: { ownerID: ME }, targetOwner: { ownerID: -1 } })
    const marchHome = (run, lordID) => run.commander.movementEvents.emit("return", { lord: { lordID }, owner: { ownerID: ME }, targetOwner: { ownerID: ME } })
    const free = (run, list = "1") => run.commander.freeCommanderCount(list)
    /** An attack plugin's wait for a commander, and what it got. */
    const waiter = run => {
        const got = {}
        run.commander.waitForCommanderAvailable("1").then(lord => (got.lord = lord))
        return got
    }

    test("takes a commander an attack plugin holds but has not sent when the troops leave, and that attack is refused the send", async () => {
        const run = autoStation()
        expect((await run.commander.waitForCommanderAvailable("1")).lordID).toBe(1)
        const waiting = waiter(run)

        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(539 * S)
        expect(run.commander.isClaimed(1), "the attack keeps its commander until the troops must leave").toBe(false)
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([1])
        expect(run.commander.commitSend(1), "the attack that held it sends nothing with it").toBe(false)
        expect(waiting.lord, "the attack that was waiting is still waiting").toBeUndefined()
        expect(run.notices.at(-1).data.outcome).toBe("stationed")
    })

    test("the attack that lost its commander has it again once the troops are home, if it never noticed", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        const waiting = waiter(run)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(800 * S)
        expect(run.commander.commitSend(1)).toBe(true)
        expect(waiting.lord).toBeUndefined()
    })

    test("the attack plugins send again once the troops are home", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        const waiting = waiter(run)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        run.commander.freeCommander(1)
        expect(waiting.lord, "the commander is out with the troops").toBeUndefined()
        await vi.advanceTimersByTimeAsync(259 * S)
        expect(waiting.lord?.lordID).toBe(1)
    })

    test("a commander the attack plugin frees while Auto Station is using it still leads the troops out", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        const waiting = waiter(run)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(540 * S)
        expect(run.commander.isClaimed(1)).toBe(true)
        expect(run.sent("cds"), "the alliance's castles are still being read").toEqual([])
        run.commander.freeCommander(1)
        await vi.advanceTimersByTimeAsync(S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([1])
        expect(waiting.lord).toBeUndefined()
    })

    test("a commander whose attack is being sent is left alone, and another one held but not sent is taken", async () => {
        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }]
        const run = autoStation({ commanders })
        await run.commander.waitForCommanderAvailable("1-2")
        await run.commander.waitForCommanderAvailable("1-2")
        expect(run.commander.commitSend(1)).toBe(true)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([2])
    })

    test("an attack hours away holds no commander until 5 minutes before the troops leave", async () => {
        const run = autoStation()
        run.attack({ lands: 3 * 3600 })
        expect(free(run)).toBe(1)
        await vi.advanceTimersByTimeAsync((3 * 3600 - 60 - 301) * S)
        expect(free(run)).toBe(1)
        expect(run.keys()).not.toContain("stationCommanderReserved")
        await vi.advanceTimersByTimeAsync(2 * S)
        expect(free(run)).toBe(0)
        expect(run.keys()).toContain("stationCommanderReserved")
    })

    test("a commander that comes home before those 5 minutes goes to the waiting attack", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        marchOut(run, 1)
        const waiting = waiter(run)
        run.attack({ lands: 3 * 3600 })
        await vi.advanceTimersByTimeAsync(100 * S)
        marchHome(run, 1)
        await vi.advanceTimersByTimeAsync(0)
        expect(waiting.lord?.lordID).toBe(1)
    })

    test("a commander already marching is left alone, and inside those 5 minutes goes to the station, not the waiting attack, once home", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        marchOut(run, 1)
        const waiting = waiter(run)

        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(run.keys(), "nothing was taken").not.toContain("stationCommanderReserved")
        marchHome(run, 1)
        expect(run.keys()).toContain("stationCommanderReserved")
        expect(waiting.lord).toBeUndefined()
        await vi.advanceTimersByTimeAsync(241 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([1])
    })

    test.each([
        ["a plain attack", {}, true],
        ["the last attack of an advisor run", { AAT: 3, AAN: 5, AAC: 5, AAL: 1 }, true],
        ["an advisor run with attacks left", { AAT: 3, AAN: 2, AAC: 5, AAL: 0 }, false],
    ])("whether it waits for the commander on the way home from %s", async (_, advisor, waits) => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        run.ownMarch({ home: true, lands: 560, UM: { L: { ID: 1, VIS: 0 }, ...advisor } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.keys().includes("stationWaitingForCommander")).toBe(waits)
        expect(run.keys().includes("stationNoCommander")).toBe(!waits)
    })

    test("with no commander free anywhere the troops stay, no error is raised, and the commander that comes home later goes to the pool", async () => {
        const run = autoStation()
        await run.commander.waitForCommanderAvailable("1")
        marchOut(run, 1)
        const waiting = waiter(run)
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.keys()).toContain("stationNoCommander")
        expect(run.sent("cds")).toEqual([])
        expect(run.notices.at(-1).data.outcome).toBe("unprotected")
        marchHome(run, 1)
        await vi.advanceTimersByTimeAsync(0)
        expect(waiting.lord?.lordID, "no reservation is left holding it").toBe(1)
    })

    test("every castle under attack gets a commander of its own when the limit is all, which is the default", async () => {
        const { mod } = loadModule("plugins/autoStation.js", { mainThread: true })
        expect(mod.pluginOptions.find(o => o.key == "stationMaxCommanders")).toMatchObject({ type: "Number", default: 0, min: 0 })

        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }, { ID: 3, VIS: 2 }]
        const run = autoStation({ commanders })
        for (const _ of commanders)
            await run.commander.waitForCommanderAvailable("1-3")
        run.attack({ id: 1, castle: 0 })
        run.attack({ id: 2, castle: 1 })
        run.attack({ id: 3, castle: 2 })
        await vi.advanceTimersByTimeAsync(700 * S)
        expect(run.sent("cds").map(p => p.SID)).toEqual([KEEP, 2001])
        expect(new Set(run.sent("cds").map(p => p.LID)).size).toBe(2)
    })

    test("a number caps how many are taken, and the castle left without one logs it", async () => {
        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }]
        const run = autoStation({ commanders, options: { stationMaxCommanders: 1 } })
        await run.commander.waitForCommanderAvailable("1-2")
        await run.commander.waitForCommanderAvailable("1-2")
        run.attack({ id: 1, castle: 0 })
        run.attack({ id: 2, castle: 1 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")).toHaveLength(1)
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Outpost", 1]])
    })

    test("a commander whose station got no sure answer counts toward the limit until its station time is up", async () => {
        const run = autoStation({ commanders: commanders(2), options: { commanderWhiteList: "1-50", stationMaxCommanders: 1, stationHours: 1 }, replies: { cds: p => p.SID == KEEP ? "silent" : 0, dcl: "silent" } })
        run.attack({ id: 1, castle: 0, lands: 600 })
        await vi.advanceTimersByTimeAsync(600 * S)
        run.attack({ id: 2, castle: 1, lands: 400 })
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP])
        expect(leftHome(run)).toEqual([["stationSetsLeftHomeCap", "Ada's Outpost", 1]])
        await vi.advanceTimersByTimeAsync(3600 * S)
        run.attack({ id: 3, castle: 1, lands: 400 })
        await vi.advanceTimersByTimeAsync(400 * S)
        expect(stations(run).map(([, castle]) => castle)).toEqual([KEEP, OUTPOST])
    })

    test("an attack called off gives the commander back, and ends a reservation that was still waiting", async () => {
        const held = autoStation()
        held.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(free(held), "held for the troops").toBe(0)
        held.bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        expect(free(held)).toBe(1)

        const waiting = autoStation()
        await waiting.commander.waitForCommanderAvailable("1")
        marchOut(waiting, 1)
        waiting.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        waiting.bot.xtHandler.emit("mrm", { MID: 42 }, 0)
        marchHome(waiting, 1)
        expect(free(waiting), "home and free, not held for an attack that is over").toBe(1)
    })

    test("an army that proves too small gives the commander back", async () => {
        const run = autoStation({ options: { stationMinArmy: 100 } })
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(300 * S)
        expect(free(run)).toBe(0)
        run.attack({ lands: 300, army: { L: [[ARCHER, 20]], M: [], R: [], RW: [] } })
        expect(free(run)).toBe(1)
    })

    test("a castle with nothing to move never holds a commander", async () => {
        const run = autoStation({ inventory: { [RAM]: 50 } })
        run.attack({ lands: 600 })
        for (const seconds of [300, 220, 21]) {
            await vi.advanceTimersByTimeAsync(seconds * S)
            expect(free(run)).toBe(1)
        }
        expect(run.keys()).toContain("stationNothingToMove")
    })

    test("a dry run names the commander it would take and never holds one", async () => {
        const free1 = autoStation({ options: { stationDryRun: true } })
        free1.attack({ lands: 600 })
        for (const seconds of [300, 220, 21]) {
            await vi.advanceTimersByTimeAsync(seconds * S)
            expect(free(free1)).toBe(1)
        }
        expect(JSON.parse(free1.logs.find(([key]) => key == "dryRunCds")[1]).LID).toBe(1)

        const run = autoStation({ options: { stationDryRun: true } })
        await run.commander.waitForCommanderAvailable("1")
        run.attack({ lands: 600 })
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds")).toEqual([])
        expect(JSON.parse(run.logs.find(([key]) => key == "dryRunCds")[1]).LID).toBe(1)
        expect([run.commander.isClaimed(1), run.commander.commitSend(1)], "the attack that holds it sends with it all the same").toEqual([false, true])
    })
})

describe("a commander the game refuses as busy (LORD_IS_USED)", () => {
    const LORD_IS_USED = 256
    const FAR = member(11, "Far", 10 * 3600, [[0, 601, 400, 400, 1]])
    const MID = member(16, "Mid", 7200, [[0, 606, 200, 250, 12]])

    test("is not tried on the next castle: one refusal, and the troops stay when no other commander can go", async () => {
        const run = autoStation({ members: [ALLY, FAR, MID], replies: { cds: () => LORD_IS_USED } })
        run.attack()
        await vi.advanceTimersByTimeAsync(545 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([1])
        expect(run.notices.at(-1).data.outcome).toBe("unprotected")
        expect(run.commander.freeCommanderCount("1"), "it stays busy, as after an attack's refusal").toBe(0)
    })

    test("is replaced by another commander, which goes to the same castle", async () => {
        const commanders = [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }]
        const run = autoStation({ commanders, members: [ALLY, FAR], replies: { cds: p => p.LID == 1 ? LORD_IS_USED : 0 } })
        run.attack()
        await vi.advanceTimersByTimeAsync(551 * S)
        expect(run.sent("cds").map(p => [p.LID, p.TX, p.TY])).toEqual([[1, ALLY_X, ALLY_Y], [2, ALLY_X, ALLY_Y]])
        expect(run.notices.at(-1).data.outcome).toBe("stationed")
        expect(run.commander.freeCommanderCount("1-2")).toBe(0)
    })

    test("never costs more than 3 refusals for one castle", async () => {
        const commanders = [1, 2, 3, 4, 5].map(ID => ({ ID, VIS: ID - 1 }))
        const run = autoStation({ commanders, replies: { cds: () => LORD_IS_USED } })
        run.attack()
        await vi.advanceTimersByTimeAsync(561 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([1, 2, 3])
    })
})

describe("under the account's commander map", () => {
    const mapped = commanderMap => {
        const run = autoStation({ commanders: [{ ID: 1, VIS: 0 }, { ID: 2, VIS: 1 }] })
        run.bot.botConfig.plugins.commander = { state: true, commanderMap }
        run.bot.events.emit("configModified")
        return run
    }

    test("only the commanders the map gives Auto Station lead the troops out", async () => {
        const run = mapped(["attackKhan", "autoStation"])
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds").map(p => p.LID)).toEqual([2])
    })

    test("with none of its own it keeps its own commander list, so a map drawn for attacks never stops an evacuation", async () => {
        const run = mapped(["attackKhan", "attackKhan"])
        expect(run.reports.findLast(report => report.plugin == "autoStation")?.reasonKey).not.toBe("statusNoCommandersAssigned")
        run.attack()
        await vi.advanceTimersByTimeAsync(541 * S)
        expect(run.sent("cds").length).toBe(1)
        expect(run.keys()).not.toContain("stationNoCommander")
    })
})
