import { createRequire } from "node:module"
import { afterEach, describe, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { playerAttackGame, profileRow, TARGET } = require("./harness/player-attack-game.cjs")
const { PluginStatus } = require("../actions.json")

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const SECOND = 1000, MINUTE = 60 * SECOND
async function runFor(ms) {
    for (let t = 0; t < ms; t += 5 * SECOND)
        await vi.advanceTimersByTimeAsync(5 * SECOND)
}
const logs = []
const started = async options => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    vi.spyOn(console, "debug").mockImplementation(() => {})
    logs.length = 0
    for (const level of ["log", "warn", "error"])
        vi.spyOn(console, level).mockImplementation((...parts) => logs.push(parts.join("")))
    const world = playerAttackGame(options)
    world.start()
    return world
}
const sentCommands = bot => bot.sent.map(([cmd]) => cmd)
const acts = bot => sentCommands(bot).filter(cmd => ["gla", "aci", "cra"].includes(cmd))
const statuses = messages => messages.filter(([type]) => type == PluginStatus).map(([, s]) => s).filter(s => s.plugin == "attackCastleLords")
const said = key => logs.filter(line => line.includes(key))

describe("Log only, which is on at first", () => {
    test("writes what it would attack and sends no General, no attack screen and no attack", async () => {
        const { bot, game, messages } = await started()
        await runFor(10 * MINUTE)

        expect(acts(bot)).toEqual([])
        expect(game.attacks).toEqual([])
        expect(said("playerAttackWould")).toHaveLength(1)
        expect(said("playerAttackWould")[0]).toContain("200:200")
        expect(said("playerAttackWould")[0]).toContain("104")
        expect(statuses(messages).at(-1)).toMatchObject({ reasonKey: "statusPlayerAttackLogOnly" })
    })

    test("is on when the setting was never stored", async () => {
        const { bot } = await started({ options: { playerLogOnly: undefined }, confirmed: true })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
    })

    test("holds even when the command counts as confirmed", async () => {
        const { bot } = await started({ confirmed: true })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
        expect(said("playerAttackReasonLogOnly")).toHaveLength(1)
    })

    test("writes the same line once, not at every look", async () => {
        await started()
        await runFor(45 * MINUTE)
        expect(said("playerAttackWould")).toHaveLength(1)
    })
})

describe("with Log only off while the player command is unconfirmed", () => {
    test("sends nothing and says the command is not confirmed", async () => {
        const { bot, game, messages } = await started({ options: { playerLogOnly: false } })
        await runFor(10 * MINUTE)

        expect(acts(bot)).toEqual([])
        expect(game.attacks).toEqual([])
        expect(said("playerAttackWould")[0]).toContain("playerAttackReasonUnconfirmed")
        expect(statuses(messages).at(-1)).toMatchObject({ reasonKey: "statusPlayerAttackUnconfirmed" })
    })

    test("does not even assign a General", async () => {
        const { game } = await started({ options: { playerLogOnly: false } })
        await runFor(10 * MINUTE)
        expect(game.assigned).toEqual([])
    })
})

describe("once the command is confirmed and Log only is off", () => {
    const live = { options: { playerLogOnly: false }, confirmed: true }

    test("assigns the General, opens the attack screen and sends one attack, in that order", async () => {
        const { bot, game } = await started(live)
        await runFor(10 * MINUTE)

        expect(acts(bot)).toEqual(["gla", "aci", "cra"])
        expect(game.assigned).toEqual([{ LID: 0, GID: 104 }])
        expect(bot.sent.find(([cmd]) => cmd == "aci")[1]).toEqual({ SX: 100, SY: 100, TX: 200, TY: 200, KID: 0 })
        const [cra] = game.attacks
        expect(cra).toMatchObject({ SX: 100, SY: 100, TX: 200, TY: 200, KID: 0, LID: 0 })
    })

    test("sends the game preset's waves, as many as the profile asks", async () => {
        const { game } = await started(live)
        await runFor(10 * MINUTE)
        const [cra] = game.attacks
        expect(cra.A).toHaveLength(3)
        for (const wave of cra.A) {
            expect(wave.M.U[0]).toEqual([546, 100])
            expect(wave.L.U[0]).toEqual([546, 50])
            expect(wave.M.T[0]).toEqual([614, 10])
        }
    })

    test("does not assign a General the commander already carries", async () => {
        const { bot } = await started({ ...live, carrying: 104 })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual(["aci", "cra"])
    })

    test("sends a profile that names no General with the commander's own, and no General command", async () => {
        const { bot } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerGeneral: 0 })] } })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual(["aci", "cra"])
    })

    test("sends a virtual preset's plan when the profile names no game preset slot", async () => {
        const plan = { kind: "manual", waves: [{ kind: "custom", left: { tools: [null, null], units: [{ item: 546, amount: 7 }, null] }, front: { tools: [null, null, null], units: [{ item: 546, amount: 9 }, null, null, null, null, null] }, right: { tools: [null, null], units: [null, null] } }], ast: [null, null, null], rw: Array(8).fill(null) }
        const { game } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerPreset: 0 })], waves: plan } })
        await runFor(10 * MINUTE)
        const [cra] = game.attacks
        expect(cra.A[0].M.U[0]).toEqual([546, 9])
        expect(cra.A[0].L.U[0]).toEqual([546, 7])
    })

    test("attacks once when the profile says once, even over a long time", async () => {
        const { game } = await started(live)
        await runFor(3 * 60 * MINUTE)
        expect(game.attacks).toHaveLength(1)
    })

    test("attacks as many times as the profile says, one attack in each cycle", async () => {
        const { game } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerTimes: 2 })] } })
        await runFor(5 * MINUTE)
        expect(game.attacks.length).toBeLessThanOrEqual(1)
        await runFor(60 * MINUTE)
        expect(game.attacks).toHaveLength(2)
    })

    test("never sends more than the day's own limit, and never two attacks in one cycle", async () => {
        const profiles = [profileRow(), profileRow({ playerCommander: 2, playerGeneral: 0, playerPreset: 2 })]
        const { game } = await started({ ...live, options: { playerLogOnly: false, maxPerDay: 1, profiles } })
        await runFor(2 * 60 * MINUTE)
        expect(game.attacks).toHaveLength(1)
    })

    test("sends one attack a cycle even with several profiles ready", async () => {
        const profiles = [profileRow({ playerGeneral: 0 }), profileRow({ playerGeneral: 0, playerX: 201 })]
        const { game } = await started({ ...live, targets: ["200:200", "201:200"], options: { playerLogOnly: false, maxPerDay: 10, profiles } })
        await runFor(3 * MINUTE)
        expect(game.attacks.length).toBeLessThanOrEqual(1)
    })

    test("a target under peace is skipped, logged once, and attacked once the peace has ended", async () => {
        const { game, peace } = await started({ ...live, owners: { target: 3600 } })
        await runFor(30 * MINUTE)
        expect(game.attacks).toEqual([])
        expect(said("playerAttackReasonTargetProtected")).toHaveLength(1)

        peace.target = -1
        await runFor(30 * MINUTE)
        expect(game.attacks).toHaveLength(1)
    })

    test("a target under beginner protection is skipped", async () => {
        const { game } = await started({ ...live, owners: { noob: 600 } })
        await runFor(30 * MINUTE)
        expect(game.attacks).toEqual([])
    })

    test("our own beginner protection holds every attack, so it is never broken by this plugin", async () => {
        const { bot, game } = await started({ ...live, owners: { own: 3600 } })
        await runFor(30 * MINUTE)
        expect(acts(bot)).toEqual([])
        expect(said("playerAttackReasonOwnProtected")).toHaveLength(1)
        expect(game.attacks).toEqual([])
    })

    test("a General the account does not own is never assigned", async () => {
        const { bot } = await started({ ...live, generals: [101] })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
        expect(said("playerAttackReasonGeneralNotOwned")).toHaveLength(1)
    })

    test("a General that another commander carries is not moved", async () => {
        const { bot, game } = await started(live)
        game.commanders.find(c => c.ID == 3).GID = 104
        game.commanders.find(c => c.ID == 0).GID = -1
        bot.xtHandler.emit("gli", { C: game.commanders }, 0)
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
        expect(said("playerAttackReasonGeneralElsewhere")).toHaveLength(1)
    })

    test("a refused General command stops the attack before the screen opens", async () => {
        const { bot, game } = await started({ ...live, refuse: cmd => cmd == "gla" ? "LORD_IS_USED" : undefined })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual(["gla"])
        expect(game.attacks).toEqual([])
    })

    test("a game preset the game does not list holds the profile", async () => {
        const { bot } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerPreset: 9 })] } })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
        expect(said("playerAttackReasonPresetMissing")).toHaveLength(1)
    })

    test("the game refusing an attack for peace holds that profile for a while and does not retry at once", async () => {
        const { bot, game } = await started({ ...live, refuse: cmd => cmd == "cra" ? "TARGET_HAS_PEACE" : undefined })
        await runFor(20 * MINUTE)
        expect(game.attacks).toEqual([])
        expect(sentCommands(bot).filter(cmd => cmd == "cra")).toHaveLength(1)
        expect(said("playerAttackRefused")[0]).toContain("TARGET_HAS_PEACE")
    })

    test("a paused profile is never looked at", async () => {
        const { bot } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerState: 0 })] } })
        await runFor(10 * MINUTE)
        expect(sentCommands(bot).filter(cmd => ["gaa", "gla", "aci", "cra"].includes(cmd))).toEqual([])
    })

    test("only a player's main castle goes: an outpost profile stays held back as unconfirmed", async () => {
        const { bot } = await started({ ...live, options: { playerLogOnly: false, profiles: [profileRow({ playerCastleType: 1 })] } })
        await runFor(10 * MINUTE)
        expect(acts(bot)).toEqual([])
    })
})

describe("the plugin's declaration", () => {
    const { loadModule } = require("./harness/load.cjs")
    const declared = () => loadModule("plugins/attack/attackCastleLords.js", { mainThread: true }).mod

    test("ships with Log only on, a daily limit, and breaks peace", () => {
        const { pluginOptions, breaksPeace } = declared()
        expect(pluginOptions.find(option => option.key == "playerLogOnly")).toMatchObject({ type: "Checkbox", default: true })
        expect(pluginOptions.find(option => option.key == "maxPerDay")).toMatchObject({ type: "Number", default: 5 })
        expect(breaksPeace).toBe(true)
    })

    test("has no gear option, since the bot picks the General only and never equips gear", () => {
        const text = JSON.stringify(declared().pluginOptions).toLowerCase()
        expect(text).not.toMatch(/equip|gear|eeq/)
    })

    test("a profile row starts paused, and its castle type and kingdom exclude Berimond", () => {
        const columns = declared().pluginOptions.find(option => option.key == "profiles").columns
        expect(columns.find(column => column.key == "playerState").selection[0]).toBe("playerStatePaused")
        expect(columns.find(column => column.key == "playerKingdom").exclude).toContain(10)
    })
})
