import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"
import { PluginCatalogEntry } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")
const { PluginStatus, PluginMemory } = require("../actions.json")
const realPlan = require("../assetMonitorPlan.js")
const { AreaType } = require("../areaTypes.js")
const en = require("../locales/en.json")

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE
const ME = 7, THEM = 99
const CAPITAL = { id: 2000, x: 700, y: 700 }
const METROPOLIS = { id: 2100, x: 810, y: 820 }
const MAIN = { id: 1000001, x: 500, y: 500 }
const NOW = Date.parse("2026-12-01T10:00:00Z")

describe("the plan: settings and options", () => {
    test("the catalog entry is accepted by the API, and Log only and Don't break while protected are on by default", () => {
        const { mod } = loadModule("plugins/assetMonitor.js", { mainThread: true })
        expect(PluginCatalogEntry.safeParse({ key: "assetMonitor", force: false, hidden: false, options: mod.pluginOptions }).error).toBeUndefined()
        expect(mod.pluginOptions).toEqual(realPlan.optionDefs())
        const byKey = key => mod.pluginOptions.find(o => o.key == key)
        expect(byKey("assetLogOnly")).toMatchObject({ type: "Checkbox", default: true })
        expect(byKey("assetProtect")).toMatchObject({ type: "Checkbox", default: true })
        expect(byKey("armyMode")).toMatchObject({ type: "ArmyMode", default: "autofill" })
        expect(byKey("commanderWhiteList")).toBeDefined()
        expect(mod.checks).toBeDefined()
    })

    test("the plugin is not tagged as ending protection while it sends nothing, and is once a confirmed command exists", () => {
        expect(loadModule("plugins/assetMonitor.js", { mainThread: true }).mod.breaksPeace).toBe(false)
        const confirmed = loadModule("plugins/assetMonitor.js", { mainThread: true, extra: { "./assetMonitorPlan.js": CONFIRMED } })
        expect(confirmed.mod.breaksPeace).toBe(true)
    })

    test("every option, status and log key is in en.json", () => {
        const keys = ["assetMonitor", "assetMonitor.description", "assetMonitor.assetLogOnly.help", "assetMonitor.assetProtect.help"]
        for (const def of realPlan.optionDefs())
            keys.push(def.key)
        keys.push("assetKindCapital", "assetKindMetropolis", "assetArmyAutofill", "assetArmyWaves", "assetArmyPreset", "assetArmyCustom")
        for (const word of ["Starting", "None", "Watching", "Unreadable", "HeldProtected", "HeldNoSource", "HeldCap", "LogOnly", "Unconfirmed", "Cleared", "GaveUp", "WaitingPeace", "WaitingTroops", "WaitingRetry"])
            keys.push(`statusAsset${word}`)
        for (const word of ["Captured", "Regained", "WouldClear", "Unconfirmed", "ProtectedHold", "NoSource", "Cap", "Cleared", "Refused", "GaveUp", "OwnerUnreadable"])
            keys.push(`asset${word}`)
        for (const key of keys)
            expect(en[key], key).toEqual(expect.any(String))
    })

    test("metropolis is area type 22, read by the monitor", () => {
        expect(AreaType.metropolis).toBe(22)
        expect(AreaType.capital).toBe(3)
        expect(realPlan.KIND_OF_AREA).toEqual({ 3: "capital", 22: "metropolis" })
    })

    test("with nothing stored, Log only and Don't break while protected are on, the check runs every 5 minutes and both kinds are watched", () => {
        expect(realPlan.readSettings(undefined)).toEqual({ logOnly: true, protect: true, minutes: 5, kinds: { capital: true, metropolis: true }, source: null })
        expect(realPlan.readSettings({ assetLogOnly: false, assetProtect: false, assetCheckMinutes: 15, assetWatchMetropolises: false, sourceCastle: { kingdom: 0, id: 4 } }))
            .toEqual({ logOnly: false, protect: false, minutes: 15, kinds: { capital: true, metropolis: false }, source: { kingdom: 0, id: 4 } })
        expect(realPlan.readSettings({ assetCheckMinutes: 0 }).minutes).toBe(1)
        expect(realPlan.readSettings({ assetCheckMinutes: 9999 }).minutes).toBe(60)
        expect(realPlan.readSettings({ assetCheckMinutes: "x" }).minutes).toBe(5)
    })
})

const castle = (id, kingdomID, type, x, y, name = "N") => ({ id, kingdomID, areaInfo: { type, x, y, extraData: [id, ME, 0, 0, 0, 0, 0, name] } })
const ALL = { capital: true, metropolis: true }

describe("the plan: which assets are watched", () => {
    test("owned capitals (3) and metropolises (22) are watched, and main castles, outposts and kingdom castles are not", () => {
        const castles = [castle(1, 0, 1, 500, 500), castle(2, 0, 3, 700, 700, "Cap"), castle(3, 1, 12, 5, 5), castle(4, 0, 22, 810, 820, "Metro"), castle(5, 0, 4, 9, 9)]
        expect(realPlan.assetsOf(castles, ALL, ME)).toEqual([
            { key: "0:700:700", kind: "capital", kingdom: 0, x: 700, y: 700, id: 2, name: "Cap", readable: true },
            { key: "0:810:820", kind: "metropolis", kingdom: 0, x: 810, y: 820, id: 4, name: "Metro", readable: true },
        ])
        expect(realPlan.assetsOf(castles, { capital: false, metropolis: true }, ME).map(a => a.kind)).toEqual(["metropolis"])
    })

    test("the owner read is trusted for an asset only when the castle list's own owner field is the account's id", () => {
        const odd = { id: 2, kingdomID: 0, areaInfo: { type: 3, x: 700, y: 700, extraData: [2, 0, 0, 0, 0, 0, 0, "Cap"] } }
        expect(realPlan.assetsOf([odd], ALL, ME)[0].readable).toBe(false)
        expect(realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, THEM)[0].readable).toBe(false)
        expect(realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, undefined)[0].readable).toBe(false)
        const untrusted = Object.values(realPlan.mergeLedger(undefined, realPlan.assetsOf([odd], ALL, ME)))[0]
        expect(realPlan.observe(untrusted, { who: "other", id: THEM }, NOW)).toEqual(untrusted)
        const proven = realPlan.mergeLedger(realPlan.mergeLedger(undefined, realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, ME)), realPlan.assetsOf([odd], ALL, ME))
        expect(proven["0:700:700"].readable).toBe(true)
    })

    test("an asset that leaves the castle list stays only while its capture is open, so a given-up capital is not reported as a capture later", () => {
        const listed = realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, ME)
        const first = realPlan.mergeLedger(undefined, listed)
        expect(realPlan.mergeLedger(first, listed)).toEqual(first)
        expect(realPlan.mergeLedger(first, [])).toEqual({})
        const captured = { "0:700:700": { ...first["0:700:700"], phase: "captured" } }
        const later = realPlan.mergeLedger(captured, [])
        expect(Object.keys(later)).toEqual(["0:700:700"])
        expect(realPlan.watched(later, { kinds: { capital: false, metropolis: true } })).toEqual([])
        expect(realPlan.watched(later, { kinds: ALL })).toHaveLength(1)
        for (const phase of ["cleared", "gaveUp", "ours"])
            expect(realPlan.mergeLedger({ "0:700:700": { ...captured["0:700:700"], phase } }, [])).toEqual({})
    })
})

describe("the plan: what the owner info says", () => {
    const area = owner => ({ type: 3, x: 700, y: 700, extraData: [2000, owner] })
    test("the account's own id is ours, another positive id is someone else's with the name the owner info gives, anything else is unknown", () => {
        expect(realPlan.ownerOf(area(ME), [], ME)).toEqual({ who: "ours", id: ME })
        expect(realPlan.ownerOf(area(THEM), [{ ownerID: THEM, name: "Raider" }], ME)).toEqual({ who: "other", id: THEM, name: "Raider" })
        expect(realPlan.ownerOf(area(THEM), undefined, ME)).toEqual({ who: "other", id: THEM, name: undefined })
        for (const odd of [area(-1), area(0), area(NaN), area(undefined), undefined, { x: 1, y: 1 }])
            expect(realPlan.ownerOf(odd, [], ME).who).toBe("unknown")
    })
})

describe("the plan: one clearing attack per capture", () => {
    const fresh = () => Object.values(realPlan.mergeLedger(undefined, realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, ME)))[0]
    const other = { who: "other", id: THEM, name: "Raider" }

    test("a first sight of our own asset starts a quiet record", () => {
        expect(realPlan.observe(fresh(), { who: "ours", id: ME }, NOW)).toMatchObject({ phase: "ours", episode: 0, tries: 0 })
    })

    test("another owner turns it into a capture, once, and the capture keeps its first time and holder", () => {
        const first = realPlan.observe(fresh(), other, NOW)
        expect(first).toMatchObject({ phase: "captured", episode: 1, capturedAt: NOW, by: { id: THEM, name: "Raider" }, tries: 0 })
        const again = realPlan.observe(first, { ...other, name: "Else" }, NOW + 5 * MINUTE)
        expect(again).toMatchObject({ phase: "captured", episode: 1, capturedAt: NOW })
    })

    test("an unanswered read changes nothing", () => {
        const captured = realPlan.observe(fresh(), other, NOW)
        expect(realPlan.observe(captured, { who: "unknown" }, NOW + MINUTE)).toBe(captured)
    })

    test("a clearing attack ends the attacking for that capture, and the asset coming back starts the next capture fresh", () => {
        const captured = realPlan.observe(fresh(), other, NOW)
        const cleared = realPlan.afterAttack(captured, { sent: true }, NOW + MINUTE)
        expect(cleared).toMatchObject({ phase: "cleared", attacks: 1 })
        expect(realPlan.observe(cleared, other, NOW + 10 * MINUTE).phase).toBe("cleared")
        const back = realPlan.observe(cleared, { who: "ours", id: ME }, NOW + HOUR)
        expect(back).toMatchObject({ phase: "ours", tries: 0 })
        expect(realPlan.observe(back, other, NOW + 2 * HOUR)).toMatchObject({ phase: "captured", episode: 2, attacks: 0 })
    })

    test("refusals count as tries and the third gives up on that capture, while peace, troops, the cap and a busy commander are not tries", () => {
        let entry = realPlan.observe(fresh(), other, NOW)
        for (const error of ["PLAYER_HAS_PEACE", "TARGET_HAS_PEACE", "NO_MORE_TROOPS", "ATTACK_LIMIT_REACHED", "LORD_IS_USED", "TIMED_OUT", "CASTLE_LOCKED"])
            entry = realPlan.afterAttack(entry, { error }, NOW)
        expect(entry).toMatchObject({ phase: "captured", tries: 0 })
        entry = realPlan.afterAttack(entry, { error: "AREA_NOT_ATTACKABLE" }, NOW)
        entry = realPlan.afterAttack(entry, { error: "AREA_NOT_ATTACKABLE" }, NOW)
        expect(entry).toMatchObject({ phase: "captured", tries: 2 })
        entry = realPlan.afterAttack(entry, { error: "AREA_NOT_ATTACKABLE" }, NOW)
        expect(entry).toMatchObject({ phase: "gaveUp", tries: 3 })
        expect(realPlan.observe(entry, other, NOW).phase).toBe("gaveUp")
        expect(realPlan.observe(entry, { who: "ours", id: ME }, NOW).phase).toBe("ours")
    })
})

describe("the plan: when a capture is cleared", () => {
    const captured = () => realPlan.observe(Object.values(realPlan.mergeLedger(undefined, realPlan.assetsOf([castle(2, 0, 3, 700, 700)], ALL, ME)))[0], { who: "other", id: THEM }, NOW)
    const ctx = (more = {}) => ({
        settings: { logOnly: false, protect: true }, protectedNow: false, capLeft: true, source: { id: 1 }, command: { fields: {} }, ...more,
    })

    test("only a capture is acted on", () => {
        const quiet = { ...captured(), phase: "ours" }
        for (const phase of ["ours", "cleared", "gaveUp"])
            expect(realPlan.decide({ ...quiet, phase }, ctx())).toEqual({ act: "none" })
    })

    test("with everything in order, the answer is send", () => {
        expect(realPlan.decide(captured(), ctx())).toEqual({ act: "send", reason: "send" })
    })

    test("Log only, an unconfirmed command, protection, an unanswered protection check, no source castle and the cap each hold the send, in that order", () => {
        const reasons = more => realPlan.decide(captured(), ctx(more))
        const worst = { protectedNow: true, source: undefined, capLeft: false }
        expect(reasons({ ...worst, settings: { logOnly: true, protect: true }, command: undefined })).toEqual({ act: "hold", reason: "logOnly" })
        expect(reasons({ ...worst, command: undefined })).toEqual({ act: "hold", reason: "unconfirmed" })
        expect(reasons(worst)).toEqual({ act: "hold", reason: "protected" })
        expect(reasons({ protectedNow: undefined })).toEqual({ act: "hold", reason: "protected" })
        expect(reasons({ source: undefined, capLeft: false })).toEqual({ act: "hold", reason: "noSource" })
        expect(reasons({ capLeft: false })).toEqual({ act: "hold", reason: "cap" })
    })

    test("the game is asked about protection only when the decision can reach that check", () => {
        const asks = more => realPlan.asksProtection(captured(), ctx(more))
        expect(asks()).toBe(true)
        expect(asks({ settings: { logOnly: true, protect: true } })).toBe(false)
        expect(asks({ command: undefined })).toBe(false)
        expect(asks({ settings: { logOnly: false, protect: false } })).toBe(false)
        expect(realPlan.asksProtection({ ...captured(), phase: "ours" }, ctx())).toBe(false)
    })

    test("with Don't break while protected off, protection does not hold the send", () => {
        expect(realPlan.decide(captured(), ctx({ protectedNow: true, settings: { logOnly: false, protect: false } })).act).toBe("send")
    })

    test("the real plan has no confirmed command, so it never answers send", () => {
        expect(realPlan.CLEAR_COMMAND).toBeUndefined()
    })

    test("the army is named in translatable words for the log: autofill, a game preset, or a written plan", () => {
        const say = parts => parts.map(part => en[part] ?? part).join("")
        expect(say(realPlan.armyParts({ mode: "autofill" }))).toBe("autofill")
        expect(say(realPlan.armyParts({ mode: "waves", waves: { waves: [{ kind: "preset", preset: 2 }] } }))).toBe("waves: preset 2")
        expect(say(realPlan.armyParts({ mode: "waves", waves: { waves: [{ kind: "custom" }, { kind: "preset", preset: 5 }] } }))).toBe("waves: custom, preset 5")
        expect(say(realPlan.assetParts({ kind: "metropolis", x: 810, y: 820 }))).toBe("metropolis 810:820")
    })
})

const unit = (wodID, role, info = {}) => ({ wodID, type: `U${wodID}`, role, fightType: "0", foodSupply: "1", ...info })
const items = { units: [unit(601, "melee", { meleeAttack: "90" }), unit(603, "ranged", { rangeAttack: "80" })] }
const DEFAULT_PRESETS = { S: [{ S: 1, SN: "Clear", A: [[], [], [], [601, 100, 603, 50], [601, 30], [603, 30]] }] }
const manualPlan = (wave = { kind: "preset", preset: 2 }) => ({ kind: "manual", waves: [wave], ast: [null, null, null], rw: Array(8).fill(null) })
const slots = (count, ...filled) => [...filled, ...Array(count - filled.length).fill(null)]
const CUSTOM_WAVE = {
    kind: "custom",
    left: { tools: slots(2), units: slots(2, { item: 601, amount: 40 }) },
    front: { tools: slots(3), units: slots(6, { item: 603, amount: 80 }) },
    right: { tools: slots(2), units: slots(2) },
}
const CONFIRMED = { ...realPlan, CLEAR_COMMAND: { fields: { ATT: 5, ICA: 2 } } }

function assetGame({ options = {}, plan = CONFIRMED, memory, castles = ["capital"], protection = { NS: 0, PMT: 0, PMS: 0 }, stock } = {}) {
    vi.useFakeTimers({ now: NOW })
    const logs = []
    for (const level of ["log", "warn", "error", "info"])
        vi.spyOn(console, level).mockImplementation((...args) => logs.push([level, ...args]))
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const bot = fakeBot()
    bot.playerInfo.level = 70
    bot.playerInfo.playerID = ME
    const waiting = bot.waitForResult
    bot.waitForResult = (key, timeout, ...rest) => Promise.race([waiting(key, timeout, ...rest), new Promise((_, reject) => setTimeout(() => reject("TIMED_OUT"), timeout))])
    bot.botConfig.plugins = {
        attack: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "3500" },
        assetMonitor: { state: true, assetLogOnly: false, assetProtect: false, assetCheckMinutes: 5, armyMode: "autofill", ...options },
    }
    if (memory)
        bot.botConfig.pluginMemory = { assetMonitor: memory }
    const messages = []
    const game = { owners: { "700:700": ME, "810:820": ME }, protection, attacks: [], reads: [], units: stock ?? [[601, 5000], [603, 5000]], presets: DEFAULT_PRESETS, refuse: undefined }
    Object.defineProperty(game, "owner", { get: () => game.owners["700:700"], set: value => { game.owners["700:700"] = value } })
    const reply = (cmd, payload, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, payload, result), 5)
    const record = (kind, x, y) => [kind == "capital" ? 3 : 22, x, y, kind == "capital" ? CAPITAL.id : METROPOLIS.id, game.owners[`${x}:${y}`], 0, 0, 0, 0, 0, "N"]
    bot.sendXT = async (cmd, params) => {
        const p = JSON.parse(params)
        bot.sent.push([cmd, p])
        switch (cmd) {
            case "gaa": {
                game.reads.push({ ...p, at: Date.now() })
                const kind = p.AX1 == 700 ? "capital" : "metropolis"
                const owner = game.owners[`${p.AX1}:${p.AY1}`]
                return reply("gaa", { KID: p.KID, AI: [record(kind, p.AX1, p.AY1)], OI: [{ OID: owner, N: owner == ME ? "Me" : "Raider" }] })
            }
            case "uap":
                return game.protection == "silent" ? undefined : reply("uap", { KID: p.KID, ...game.protection })
            case "gas":
                return reply("gas", game.presets)
            case "adi":
                return reply("adi", { gaa: { AI: record("capital", p.TX, p.TY) }, SCID: MAIN.id, gui: { I: game.units.map(([w, n]) => [w, n]) }, gli: { C: [] }, AE: [] })
            case "cra": {
                if (game.refuse)
                    return reply("cra", {}, game.refuse)
                game.attacks.push(p)
                return reply("cra", { AAM: { M: { KID: p.KID, TA: [3, p.TX, p.TY], TT: 100, PT: 0 } } })
            }
            default:
                return undefined
        }
    }
    const pool = { asked: [], freed: [], refused: [], held: false, waiters: [] }
    pool.release = () => { pool.held = false; pool.waiters.splice(0).forEach(resolve => resolve()) }
    const commander = {
        waitForCommanderAvailable: async (...args) => {
            pool.asked.push(args)
            if (pool.held)
                await new Promise(resolve => pool.waiters.push(resolve))
            return { lordID: 3, getEffects: () => ({}) }
        },
        freeCommander: id => pool.freed.push(id),
        commanderRefused: id => pool.refused.push(id),
    }
    loadModule("plugins/assetMonitor.js", {
        bot, items, parentPort: { postMessage: message => messages.push(structuredClone(message)), on() {} },
        extra: { "./commander.js": commander, "./assetMonitorPlan.js": plan },
    })
    const protocols = require("../protocols.js")
    const unitsOf = list => list.map(([wodID, amount]) => ({ unitInfo: items.units.find(u => u.wodID == wodID), amount }))
    protocols.castles.push(
        { id: MAIN.id, kingdomID: 0, areaInfo: { type: protocols.AreaType.mainCastle, x: MAIN.x, y: MAIN.y, extraData: [MAIN.id, ME, 0, 0, 0, 0, 0, "Keep"] }, unitInventory: unitsOf(game.units) },
        ...castles.includes("capital") ? [castle(CAPITAL.id, 0, 3, CAPITAL.x, CAPITAL.y, "Capital")] : [],
        ...castles.includes("metropolis") ? [castle(METROPOLIS.id, 0, 22, METROPOLIS.x, METROPOLIS.y, "Metropolis")] : [],
    )
    bot.events.emit("load")
    const statuses = () => messages.filter(([type, s]) => type == PluginStatus && s.plugin == "assetMonitor").map(([, s]) => s)
    const memoryWrites = () => messages.filter(([type, p]) => type == PluginMemory && p.plugin == "assetMonitor" && p.key == "assets").map(([, p]) => p.value)
    const sent = cmd => bot.sent.filter(([c]) => c == cmd).map(([, p]) => p)
    const logged = key => logs.filter(([, k]) => k == key)
    return { bot, game, pool, protocols, statuses, status: () => statuses().at(-1), sent, logs, logged, memoryWrites, castleOf: id => protocols.castles.find(c => c.id == id) }
}

const run = (ms = 7 * MINUTE) => vi.advanceTimersByTimeAsync(ms)

describe("detecting a capture", () => {
    test("a quiet check reads each watched asset once and sends nothing else", async () => {
        const { game, bot, status } = assetGame({ castles: ["capital", "metropolis"] })
        await run(6 * MINUTE)
        expect(game.reads.length).toBeGreaterThanOrEqual(2)
        const perCheck = new Map()
        for (const read of game.reads)
            perCheck.set(`${read.AX1}:${read.AY1}`, (perCheck.get(`${read.AX1}:${read.AY1}`) ?? 0) + 1)
        expect([...perCheck.keys()].sort()).toEqual(["700:700", "810:820"])
        expect(bot.sent.map(([cmd]) => cmd).filter(cmd => ["uap", "adi", "cra"].includes(cmd))).toEqual([])
        expect(status()).toMatchObject({ state: "running", reasonKey: "statusAssetWatching", params: { assets: 2 } })
    })

    test("over 24 hours with nothing captured, each check sends one read per asset and no other command", async () => {
        const { game, bot } = assetGame({ castles: ["capital", "metropolis"] })
        await run(24 * HOUR)
        const times = key => game.reads.filter(read => `${read.AX1}:${read.AY1}` == key).map(read => read.at)
        const capital = times("700:700"), metropolis = times("810:820")
        expect(capital.length).toBeGreaterThan(24 * 60 / 5 * 0.85)
        expect(capital.length).toBeLessThan(24 * 60 / 4 + 2)
        expect(Math.abs(metropolis.length - capital.length)).toBeLessThanOrEqual(1)
        for (const list of [capital, metropolis])
            list.slice(1).forEach((at, i) => expect(at - list[i]).toBeGreaterThanOrEqual(4 * MINUTE))
        expect(bot.sent.map(([cmd]) => cmd).filter(cmd => ["uap", "adi", "cra"].includes(cmd))).toEqual([])
    })

    test("with no capital or metropolis, nothing is read and the status says so", async () => {
        const { game, status } = assetGame({ castles: [] })
        await run(6 * MINUTE)
        expect(game.reads).toEqual([])
        expect(status()).toMatchObject({ state: "waiting", reasonKey: "statusAssetNone" })
    })

    test("a seeded capture sends one clearing attack, with the confirmed command's fields, from the main castle", async () => {
        const { game, sent, logged, status } = assetGame()
        await run(6 * MINUTE)
        expect(game.attacks).toEqual([])
        game.owner = THEM
        await run(7 * MINUTE)
        expect(game.attacks).toHaveLength(1)
        expect(game.attacks[0]).toMatchObject({ SX: MAIN.x, SY: MAIN.y, TX: CAPITAL.x, TY: CAPITAL.y, KID: 0, LID: 3, ATT: 5, ICA: 2 })
        expect(sent("adi")).toEqual([{ SX: MAIN.x, SY: MAIN.y, TX: CAPITAL.x, TY: CAPITAL.y, KID: 0 }])
        expect(logged("assetCaptured")).toHaveLength(1)
        expect(logged("assetCleared")).toHaveLength(1)
        expect(status()).toMatchObject({ reasonKey: "statusAssetCleared" })
    })

    test("later checks of the same capture send no second attack, and the asset coming back and being taken again sends one more", async () => {
        const { game, logged } = assetGame()
        await run(6 * MINUTE)
        game.owner = THEM
        await run(30 * MINUTE)
        expect(game.attacks).toHaveLength(1)
        game.owner = ME
        await run(7 * MINUTE)
        expect(logged("assetRegained")).toHaveLength(1)
        game.owner = THEM
        await run(7 * MINUTE)
        expect(game.attacks).toHaveLength(2)
    })

    test("a restart in the same capture sends nothing again, because the capture is kept in the plugin's memory", async () => {
        const first = assetGame()
        await run(6 * MINUTE)
        first.game.owner = THEM
        await run(7 * MINUTE)
        expect(first.game.attacks).toHaveLength(1)
        const kept = first.memoryWrites().at(-1)
        vi.useRealTimers()
        const again = assetGame({ memory: { assets: kept } })
        again.game.owner = THEM
        await run(7 * MINUTE)
        expect(again.game.attacks).toEqual([])
    })

    test("a capture that is already there when the bot starts is cleared too", async () => {
        const world = assetGame()
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("a read the game does not answer decides nothing", async () => {
        const world = assetGame()
        await run(6 * MINUTE)
        world.bot.sendXT = async (cmd, params) => { world.bot.sent.push([cmd, JSON.parse(params)]) }
        await run(12 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.logged("assetCaptured")).toEqual([])
    })
})

describe("protection", () => {
    test("with Don't break while protected on, a capture while protected sends nothing, says why, and attacks once the protection ends", async () => {
        const world = assetGame({ options: { assetProtect: true }, protection: { NS: 3600, PMT: 0, PMS: 0 } })
        await run(6 * MINUTE)
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.sent("adi")).toEqual([])
        expect(world.status()).toMatchObject({ state: "waiting", reasonKey: "statusAssetHeldProtected" })
        expect(world.logged("assetProtectedHold").length).toBeGreaterThan(0)
        expect(world.logged("assetProtectedHold")).toHaveLength(1)
        world.game.protection = { NS: 0, PMT: 0, PMS: 0 }
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("peace that protects holds the send too", async () => {
        const world = assetGame({ options: { assetProtect: true }, protection: { NS: 0, PMT: 7200, PMS: 1 } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
    })

    test("a protection check the game does not answer counts as protected, so nothing is sent", async () => {
        const world = assetGame({ options: { assetProtect: true }, protection: "silent" })
        world.game.owner = THEM
        await run(8 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetHeldProtected" })
    })

    test("with Don't break while protected off, protection is not asked about and the clear goes", async () => {
        const world = assetGame({ options: { assetProtect: false }, protection: { NS: 3600, PMT: 0, PMS: 0 } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
        expect(world.sent("uap")).toEqual([])
    })

    test("protection that begins while the clear waits for a commander still stops it", async () => {
        const world = assetGame({ options: { assetProtect: true } })
        world.pool.held = true
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.pool.asked).toHaveLength(1)
        world.game.protection = { NS: 3600, PMT: 0, PMS: 0 }
        world.pool.release()
        await run(MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.pool.freed).toContain(3)
    })
})

describe("what stays log only", () => {
    test("with Log only on, a capture logs the attack it would send with its castle and army, and sends nothing to the game but the reads", async () => {
        const world = assetGame({ options: { assetLogOnly: true } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.sent("adi")).toEqual([])
        expect(world.sent("cra")).toEqual([])
        expect(world.pool.asked).toEqual([])
        const [would] = world.logged("assetWouldClear")
        expect(would.slice(2)).toEqual(["assetKindCapital", " 700:700", ", ", "Keep", ", ", "assetArmyAutofill"])
        expect(world.logged("assetWouldClear")).toHaveLength(1)
        expect(world.status()).toMatchObject({ state: "waiting", reasonKey: "statusAssetLogOnly" })
    })

    test("Log only is on by default: with no setting stored, nothing is sent even with a confirmed command", async () => {
        const world = assetGame({ options: { assetLogOnly: undefined } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.logged("assetWouldClear")).toHaveLength(1)
    })

    test("with Log only off but the command not confirmed yet, nothing is sent and the log says it would clear and why it cannot", async () => {
        const world = assetGame({ plan: realPlan })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.sent("adi")).toEqual([])
        expect(world.sent("cra")).toEqual([])
        expect(world.pool.asked).toEqual([])
        const [unconfirmed] = world.logged("assetUnconfirmed")
        expect(unconfirmed.slice(2)).toEqual(["assetKindCapital", " 700:700", ", ", "Keep", ", ", "assetArmyAutofill"])
        expect(world.logged("assetUnconfirmed")).toHaveLength(1)
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetUnconfirmed" })
    })

    test("Log only switched on while a commander is awaited stops the send", async () => {
        const world = assetGame()
        world.pool.held = true
        world.game.owner = THEM
        await run(7 * MINUTE)
        world.bot.botConfig.plugins.assetMonitor.assetLogOnly = true
        world.pool.release()
        await run(MINUTE)
        expect(world.game.attacks).toEqual([])
    })
})

describe("the army", () => {
    test("autofill builds the first wave from the source castle's stock and takes it out of the stock", async () => {
        const world = assetGame()
        world.game.owner = THEM
        await run(7 * MINUTE)
        const [cra] = world.game.attacks
        const [wave] = cra.A
        expect(wave.M.U[0]).toEqual([601, 192])
        expect(wave.L.U[0]).toEqual([601, 64])
        expect(wave.R.U[0]).toEqual([601, 64])
        const keep = world.castleOf(MAIN.id)
        expect(keep.unitInventory.find(u => u.unitInfo.wodID == 601).amount).toBeLessThan(5000)
    })

    test("with too few troops in the castle, nothing is sent, the capture stays, and the status says why", async () => {
        const world = assetGame({ stock: [[601, 20]] })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.status()).toMatchObject({ state: "waiting", reasonKey: "statusAssetWaitingTroops" })
        world.castleOf(MAIN.id).unitInventory[0].amount = 5000
        world.game.units = [[601, 5000]]
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("a wave that names an in-game preset sends what the game lists for that preset", async () => {
        const world = assetGame({ options: { armyMode: "waves", waves: manualPlan({ kind: "preset", preset: 2 }) } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        const [cra] = world.game.attacks
        expect(world.sent("gas")).toHaveLength(1)
        expect(cra.A[0].M.U.slice(0, 2)).toEqual([[601, 100], [603, 50]])
        expect(cra.A[0].L.U[0]).toEqual([601, 30])
        expect(cra.A[0].R.U[0]).toEqual([603, 30])
    })

    test("a preset the game does not list stops the plugin with a status and sends nothing", async () => {
        const world = assetGame({ options: { armyMode: "waves", waves: manualPlan({ kind: "preset", preset: 9 }) } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.statuses().some(s => s.state == "error" && s.reasonKey == "statusArmyServerPreset")).toBe(true)
    })

    test("a virtual preset, which reaches the bot as its plan, sends the plan's units", async () => {
        const world = assetGame({ options: { armyMode: "waves", waves: manualPlan(CUSTOM_WAVE) } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        const [cra] = world.game.attacks
        expect(cra.A[0].L.U[0]).toEqual([601, 40])
        expect(cra.A[0].M.U[0]).toEqual([603, 80])
    })

    test("an army that cannot be sent stops with the army's own status and sends nothing", async () => {
        const world = assetGame({ options: { armyMode: "waves" } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.statuses().some(s => s.state == "error" && s.reasonKey == "statusArmyNoPlan")).toBe(true)
    })

    test("the source castle can be picked, and a pick in another kingdom or the asset itself falls back to the kingdom's main castle", async () => {
        const world = assetGame({ options: { sourceCastle: { kingdom: 0, id: CAPITAL.id } } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks[0]).toMatchObject({ SX: MAIN.x, SY: MAIN.y })
    })

    test("with no castle in the kingdom to send from, nothing is sent and the status says so", async () => {
        const world = assetGame()
        world.protocols.castles.splice(world.protocols.castles.findIndex(c => c.id == MAIN.id), 1)
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetHeldNoSource" })
    })
})

describe("the commander pool and the account's cap", () => {
    test("every commander held: the clear waits for one, asking the pool as this plugin so the commander map applies, and goes when one frees", async () => {
        const world = assetGame()
        world.pool.held = true
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.pool.asked).toHaveLength(1)
        expect(world.pool.asked[0][3]).toMatch(/assetMonitor\.js$/)
        await run(10 * MINUTE)
        expect(world.pool.asked).toHaveLength(1)
        world.pool.release()
        await run(MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("the plugin uses the commander list it is given", async () => {
        const world = assetGame({ options: { commanderWhiteList: "2;3" } })
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.pool.asked[0][0]).toBe("2;3")
    })

    test("with the account's daily cap reached, no attack is sent, no commander is kept, and the clear goes when there is room", async () => {
        const world = assetGame()
        world.bot.botConfig.plugins.attack.attackLimit = "1"
        world.bot.xtHandler.emit("gai", { AC: 1, ACTH: 1 }, 0)
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.game.attacks).toEqual([])
        expect(world.sent("cra")).toEqual([])
        expect(world.status()).toMatchObject({ state: "waiting", reasonKey: "statusAssetHeldCap" })
        expect(world.pool.asked).toEqual([])
        world.bot.botConfig.plugins.attack.attackLimit = "3500"
        world.bot.xtHandler.emit("gai", { AC: 0, ACTH: 3500 }, 0)
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("a refusal for peace is not a try: the commander is freed and the clear is tried again at the next check", async () => {
        const world = assetGame()
        world.game.refuse = Number(Object.keys(require("../err.json")).find(code => require("../err.json")[code] == "PLAYER_HAS_PEACE"))
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetWaitingPeace" })
        expect(world.pool.freed).toContain(3)
        world.game.refuse = undefined
        await run(40 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
    })

    test("three other refusals in a row give up on that capture and say so", async () => {
        const world = assetGame()
        world.game.refuse = Number(Object.keys(require("../err.json")).find(code => require("../err.json")[code] == "AREA_NOT_ATTACKABLE"))
        world.game.owner = THEM
        await run(HOUR)
        expect(world.status()).toMatchObject({ state: "error", reasonKey: "statusAssetGaveUp" })
        expect(world.sent("cra").length).toBe(3)
        await run(HOUR)
        expect(world.sent("cra").length).toBe(3)
    })
})

describe("an owner read that cannot be trusted", () => {
    test("when the castle list's owner field is not the account's id, the monitor reads nothing, decides nothing and says so once", async () => {
        const world = assetGame()
        world.castleOf(CAPITAL.id).areaInfo.extraData[1] = 0
        world.game.owner = THEM
        await run(HOUR)
        expect(world.game.reads).toEqual([])
        expect(world.game.attacks).toEqual([])
        expect(world.logged("assetCaptured")).toEqual([])
        expect(world.logged("assetOwnerUnreadable")).toHaveLength(1)
        expect(world.logged("assetOwnerUnreadable")[0].slice(2)).toEqual(["assetKindCapital", " 700:700"])
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetUnreadable", params: { asset: "700:700" } })
    })

    test("one unreadable asset does not stop the others from being watched", async () => {
        const world = assetGame({ castles: ["capital", "metropolis"] })
        world.castleOf(CAPITAL.id).areaInfo.extraData[1] = 0
        await run(6 * MINUTE)
        expect(new Set(world.game.reads.map(read => `${read.AX1}:${read.AY1}`))).toEqual(new Set(["810:820"]))
    })
})

describe("Log only and the unconfirmed command do not ask about protection", () => {
    test("a captured asset in Log only, with Don't break while protected on, sends no protection check over 24 hours and logs the would-be attack once", async () => {
        const world = assetGame({ options: { assetLogOnly: true, assetProtect: true } })
        world.game.owner = THEM
        await run(24 * HOUR)
        expect(world.sent("uap")).toEqual([])
        expect(world.logged("assetWouldClear")).toHaveLength(1)
        expect(world.game.attacks).toEqual([])
    })

    test("an unconfirmed command with Log only off sends no protection check over 24 hours either", async () => {
        const world = assetGame({ plan: realPlan, options: { assetProtect: true } })
        world.game.owner = THEM
        await run(24 * HOUR)
        expect(world.sent("uap")).toEqual([])
        expect(world.logged("assetUnconfirmed")).toHaveLength(1)
    })

    test("with a confirmed command and Log only off, protection is asked about at each check while the capture stays held", async () => {
        const world = assetGame({ options: { assetProtect: true }, protection: { NS: 3600, PMT: 0, PMS: 0 } })
        world.game.owner = THEM
        await run(HOUR)
        expect(world.sent("uap").length).toBeGreaterThan(5)
    })
})

describe("a capital the player gave up", () => {
    test("is forgotten when it leaves the castle list unseen, so its next owner is not reported as a capture", async () => {
        const world = assetGame()
        await run(6 * MINUTE)
        const readsBefore = world.game.reads.length
        world.protocols.castles.splice(world.protocols.castles.findIndex(c => c.id == CAPITAL.id), 1)
        world.game.owner = THEM
        await run(HOUR)
        expect(world.game.reads.length).toBe(readsBefore)
        expect(world.logged("assetCaptured")).toEqual([])
        expect(world.game.attacks).toEqual([])
        expect(world.memoryWrites().at(-1)).toEqual({})
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetNone" })
    })

    test("a capture the monitor saw stays after the asset leaves the list until it is cleared, and is forgotten after that", async () => {
        const world = assetGame({ options: { assetLogOnly: true } })
        await run(6 * MINUTE)
        world.game.owner = THEM
        await run(7 * MINUTE)
        expect(world.logged("assetCaptured")).toHaveLength(1)
        world.protocols.castles.splice(world.protocols.castles.findIndex(c => c.id == CAPITAL.id), 1)
        await run(HOUR)
        expect(Object.values(world.memoryWrites().at(-1))).toMatchObject([{ phase: "captured" }])
        expect(world.game.attacks).toEqual([])
        world.bot.botConfig.plugins.assetMonitor.assetLogOnly = false
        await run(7 * MINUTE)
        expect(world.game.attacks).toHaveLength(1)
        await run(HOUR)
        expect(world.game.attacks).toHaveLength(1)
        expect(world.memoryWrites().at(-1)).toEqual({})
    })
})

describe("the log and the status read plainly", () => {
    test("log lines carry translatable words and readable parts, not JSON, and the status names the place by its position", async () => {
        const world = assetGame({ options: { assetLogOnly: true } })
        await run(6 * MINUTE)
        world.game.owner = THEM
        await run(7 * MINUTE)
        const [captured] = world.logged("assetCaptured")
        expect(captured.slice(2, 5)).toEqual(["assetKindCapital", " 700:700", ", "])
        expect(captured[5]).toMatch(/^(Raider|99)$/)
        for (const [, , ...parts] of world.logs)
            for (const part of parts)
                expect(String(part)).not.toMatch(/[{}"]/)
        expect(world.status()).toMatchObject({ reasonKey: "statusAssetLogOnly", params: { asset: "700:700" } })
        world.game.owner = ME
        await run(7 * MINUTE)
        expect(world.logged("assetRegained")[0].slice(2)).toEqual(["assetKindCapital", " 700:700"])
    })

    test("the status wording has no English kind word and no count that needs a plural", () => {
        for (const key of Object.keys(en).filter(key => key.startsWith("statusAsset")))
            expect(en[key], key).not.toMatch(/^(capital|metropolis)/)
        expect(en.statusAssetWatching).toContain("{{assets}}")
    })
})

describe("one check spaces its reads like a person", () => {
    test("two watched assets are read at least 1.5 seconds apart, and the pause is not added before the first read", async () => {
        const world = assetGame({ castles: ["capital", "metropolis"] })
        await run(30 * MINUTE)
        const times = world.game.reads.map(read => read.at)
        const gaps = times.slice(1).map((at, i) => at - times[i]).filter(gap => gap < MINUTE)
        expect(gaps.length).toBeGreaterThan(3)
        for (const gap of gaps)
            expect(gap).toBeGreaterThanOrEqual(1500)
        expect(times[0] - NOW).toBeLessThan(45 * SECOND)
    })
})

describe("the siege push", () => {
    test("a css push brings the next check forward, and the check is still one read per asset", async () => {
        const world = assetGame()
        await run(6 * MINUTE)
        const before = world.game.reads.length
        world.game.owner = THEM
        world.bot.xtHandler.emit("css", { anything: 1 }, 0)
        await run(MINUTE)
        expect(world.game.reads.length - before).toBe(1)
        expect(world.logged("assetCaptured")).toHaveLength(1)
    })
})
