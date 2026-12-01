import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const plan = require("../playerAttackPlan.js")

const row = (extra = {}) => ({ playerState: 1, playerKingdom: 0, playerX: 200, playerY: 200, playerCastleType: 0, sourceCastle: { kingdom: 0, id: -1 }, playerCommander: 1, playerGeneral: 104, playerPreset: 2, playerWaves: 3, playerTimes: 1, ...extra })

const ready = (extra = {}) => ({
    logOnly: false, confirmed: true, ownProtected: false,
    target: { areaType: 1, isPlayer: true, ownerID: 2000002, peaceLeft: -1, noobLeft: -1 },
    source: { kingdom: 0 },
    commander: { ID: 0, VIS: 0, GID: 104 }, commanderListed: true,
    roster: new Set([104]), generalHolder: 0,
    presets: new Set([1, 2]),
    planUsable: true, sentToday: 0, maxPerDay: 5, timesSent: 0,
    ...extra,
})

describe("the profiles a player writes", () => {
    test("a row becomes a profile with the castle type as the game's area type", () => {
        const { profiles, bad } = plan.readProfiles({ profiles: [row(), row({ playerCastleType: 1 }), row({ playerCastleType: 2, playerKingdom: 1, sourceCastle: { kingdom: 1, id: 55 } })] })
        expect(bad).toBe(0)
        expect(profiles.map(p => p.areaType)).toEqual([1, 4, 12])
        expect(profiles[0]).toMatchObject({ ready: true, kingdom: 0, x: 200, y: 200, commander: 1, general: 104, preset: 2, waves: 3, times: 1, source: { kingdom: 0, id: -1 } })
    })

    test("a new row starts paused, and a paused profile is never ready", () => {
        const { profiles } = plan.readProfiles({ profiles: [row({ playerState: 0 })] })
        expect(profiles[0].ready).toBe(false)
        expect(plan.verdict(profiles[0], ready())).toBe("paused")
    })

    test("a row that cannot be read is left out and counted, and the rest are kept", () => {
        const rows = [row({ playerX: -3 }), row({ playerY: 99999 }), row({ sourceCastle: undefined }), row({ playerPreset: 31 }), row({ playerWaves: 0 }), row({ playerCastleType: 7 }), row({ playerKingdom: 10 }), row()]
        const { profiles, bad } = plan.readProfiles({ profiles: rows })
        expect(profiles).toHaveLength(1)
        expect(bad).toBe(7)
    })

    test("nothing stored is no profiles", () => {
        expect(plan.readProfiles({})).toEqual({ profiles: [], bad: 0 })
    })

    test("the same target with a different commander is a different profile key", () => {
        const { profiles } = plan.readProfiles({ profiles: [row(), row({ playerCommander: 2 })] })
        expect(new Set(profiles.map(p => p.key)).size).toBe(2)
    })
})

describe("what holds a profile back", () => {
    const [profile] = plan.readProfiles({ profiles: [row()] }).profiles

    test("with every check passed and the command confirmed it goes", () => {
        expect(plan.verdict(profile, ready())).toBeUndefined()
    })

    test("Log only holds it after every other check has passed, so the log shows what would be sent", () => {
        expect(plan.verdict(profile, ready({ logOnly: true }))).toBe("logOnly")
    })

    test("an unconfirmed command holds it, whatever else is true", () => {
        expect(plan.verdict(profile, ready({ confirmed: false }))).toBe("unconfirmed")
    })

    test("the command shipped with the bot is not confirmed for players, so nothing can go", () => {
        expect(plan.PLAYER_ATTACK_CONFIRMED).toBe(false)
    })

    test.each([
        ["a castle that is not on the account", { source: undefined }, "noCastle"],
        ["a source castle in another kingdom", { source: { kingdom: 1 } }, "noCastle"],
        ["a target the game did not show", { target: undefined }, "targetUnreadable"],
        ["an empty spot", { target: { areaType: 1, isPlayer: false } }, "targetWrong"],
        ["another kind of castle than the profile says", { target: { areaType: 12, isPlayer: true, peaceLeft: -1, noobLeft: -1 } }, "targetWrong"],
        ["one of our own castles", { target: { areaType: 1, isPlayer: true, ownerID: 7, own: true, peaceLeft: -1, noobLeft: -1 } }, "targetWrong"],
        ["a target under peace", { target: { areaType: 1, isPlayer: true, peaceLeft: 3600, noobLeft: -1 } }, "targetProtected"],
        ["a target under beginner protection", { target: { areaType: 1, isPlayer: true, peaceLeft: -1, noobLeft: 600 } }, "targetProtected"],
        ["our own beginner protection", { ownProtected: true }, "ownProtected"],
        ["a commander number the account lacks", { commander: undefined }, "noCommander"],
        ["a commander the plugin's list leaves out", { commanderListed: false }, "commanderNotListed"],
        ["a General the account does not own", { roster: new Set([101]) }, "generalNotOwned"],
        ["a General that is not read yet", { roster: undefined }, "generalNotOwned"],
        ["a General that another commander carries", { generalHolder: 3 }, "generalElsewhere"],
        ["a game preset the game does not list", { presets: new Set([1]) }, "presetMissing"],
        ["the day's own limit used up", { sentToday: 5 }, "dailyLimit"],
    ])("%s holds it back even with Log only on", (_, facts, reason) => {
        expect(plan.verdict(profile, ready({ logOnly: true, ...facts }))).toBe(reason)
        expect(plan.verdict(profile, ready({ logOnly: false, ...facts }))).toBe(reason)
    })

    test("a General needs a commander named, since the bot cannot tell whether another one carries it", () => {
        const [anyCommander] = plan.readProfiles({ profiles: [row({ playerCommander: 0 })] }).profiles
        expect(plan.verdict(anyCommander, ready({ commander: undefined }))).toBe("noCommander")
    })

    test("a profile on the module's wave plan is held back while that plan cannot be sent", () => {
        const [onPlan] = plan.readProfiles({ profiles: [row({ playerPreset: 0 })] }).profiles
        expect(plan.verdict(onPlan, ready({ logOnly: true, planUsable: false }))).toBe("planUnusable")
    })

    test("a General that is already on the chosen commander is not a conflict", () => {
        expect(plan.verdict(profile, ready({ generalHolder: 0 }))).toBeUndefined()
    })

    test("a profile with no General set sends with the commander's own, and needs no roster", () => {
        const [noGeneral] = plan.readProfiles({ profiles: [row({ playerGeneral: 0 })] }).profiles
        expect(plan.verdict(noGeneral, ready({ roster: undefined }))).toBeUndefined()
    })

    test("a profile on the module's wave plan, with no game preset, needs no preset list", () => {
        const [onPlan] = plan.readProfiles({ profiles: [row({ playerPreset: 0 })] }).profiles
        expect(plan.verdict(onPlan, ready({ presets: undefined }))).toBeUndefined()
    })

    test("a profile that sent as often as it asks for is done", () => {
        expect(plan.verdict(profile, ready({ timesSent: 1 }))).toBe("done")
    })

    test("only a player's main castle has a confirmed attack screen, so an outpost or a kingdom castle never goes", () => {
        const [outpost] = plan.readProfiles({ profiles: [row({ playerCastleType: 1 })] }).profiles
        expect(plan.verdict(outpost, ready({ target: { areaType: 4, isPlayer: true, peaceLeft: -1, noobLeft: -1 } }))).toBe("unconfirmed")
    })
})

describe("the army of a profile", () => {
    test("a game preset slot becomes that many waves of the preset", () => {
        const [profile] = plan.readProfiles({ profiles: [row({ playerPreset: 2, playerWaves: 3 })] }).profiles
        const army = plan.armyFor(profile, { mode: "waves", waves: { kind: "manual", waves: [{ kind: "preset", preset: 9 }] } })
        expect(army.waves.waves).toEqual([{ kind: "preset", preset: 2 }, { kind: "preset", preset: 2 }, { kind: "preset", preset: 2 }])
        expect(army.waves.ast).toEqual([null, null, null])
        expect(army.waves.rw).toHaveLength(8)
    })

    test("slot 0 uses the module's own plan, which may be a virtual preset the runner swapped in", () => {
        const [profile] = plan.readProfiles({ profiles: [row({ playerPreset: 0 })] }).profiles
        const modulePlan = { mode: "waves", waves: { kind: "manual", waves: [{ kind: "preset", preset: 9 }] } }
        expect(plan.armyFor(profile, modulePlan)).toBe(modulePlan)
    })

    test("slot 0 with no module plan has no army", () => {
        const [profile] = plan.readProfiles({ profiles: [row({ playerPreset: 0 })] }).profiles
        expect(plan.armyFor(profile, null)).toBeNull()
    })
})

describe("the General command", () => {
    test("assigns the General to the commander's id, the shape the live trace showed", () => {
        expect(plan.assignRequest({ ID: 0 }, 104)).toEqual({ LID: 0, GID: 104 })
    })

    test("is needed only when the commander carries another General", () => {
        expect(plan.needsAssign({ ID: 0, GID: 104 }, 104)).toBe(false)
        expect(plan.needsAssign({ ID: 0, GID: -1 }, 104)).toBe(true)
        expect(plan.needsAssign({ ID: 0, GID: 101 }, 104)).toBe(true)
        expect(plan.needsAssign({ ID: 0, GID: 101 }, 0)).toBe(false)
    })
})
