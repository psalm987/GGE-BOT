const { AreaType } = require("./areaTypes.js")

/**
 * Whether the `cra` for another player's castle is confirmed. The captured fields are an NPC target's, and the
 * trace sent no attack on a player, so this stays false until one is captured. While it is false the plugin sends
 * nothing and writes what it would send.
 */
const PLAYER_ATTACK_CONFIRMED = false

const CASTLE_TYPES = [AreaType.mainCastle, AreaType.outpost, AreaType.externalKingdom]
/** The attack screen (`aci`) was seen only on a player's main castle. */
const CONFIRMED_SCREEN_TYPES = [AreaType.mainCastle]

const SERVER_PRESETS = 30
const MAX_COORDINATE = 2000
const MAX_COMMANDER = 50
const MAX_WAVES = 25
const MAX_TIMES = 20
const EXCLUDED_KINGDOMS = [10]
const COURTYARD_SLOTS = 8
const SUPPORT_TOOL_SLOTS = 3

const COLUMNS = [
    { key: "playerKingdom", type: "kingdom", exclude: EXCLUDED_KINGDOMS },
    { key: "playerX", type: "number", min: 0, max: MAX_COORDINATE, default: 0 },
    { key: "playerY", type: "number", min: 0, max: MAX_COORDINATE, default: 0 },
    { key: "playerCastleType", type: "choice", selection: ["playerCastleMain", "playerCastleOutpost", "playerCastleKingdom"] },
    { key: "playerState", type: "choice", selection: ["playerStatePaused", "playerStateReady"] },
    { key: "sourceCastle", type: "castle" },
    /** The choice's index is the commander's number, so 0 is any of the commanders picked in the commander tiles. */
    { key: "playerCommander", type: "choice", selection: ["playerCommanderAny", ...Array.from({ length: MAX_COMMANDER }, (_, index) => String(index + 1))] },
    { key: "playerGeneral", type: "number", min: 0, max: 1_000_000, default: 0 },
    { key: "playerPreset", type: "number", min: 0, max: SERVER_PRESETS, default: 0 },
    { key: "playerWaves", type: "number", min: 1, max: MAX_WAVES, default: 1 },
    { key: "playerTimes", type: "number", min: 1, max: MAX_TIMES, default: 1 },
]

const isInt = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const isCastleRef = ref => ref && typeof ref == "object" && Number.isInteger(ref.kingdom) && ref.kingdom >= 0 && Number.isInteger(ref.id)

function readProfile(row) {
    if (!row || typeof row != "object")
        return undefined
    const profile = {
        ready: row.playerState === 1,
        kingdom: row.playerKingdom, x: row.playerX, y: row.playerY,
        areaType: CASTLE_TYPES[row.playerCastleType],
        source: row.sourceCastle,
        commander: row.playerCommander, general: row.playerGeneral, preset: row.playerPreset, waves: row.playerWaves, times: row.playerTimes,
    }
    const ok = isInt(profile.kingdom, 0, 99) && !EXCLUDED_KINGDOMS.includes(profile.kingdom) &&
        isInt(profile.x, 0, MAX_COORDINATE) && isInt(profile.y, 0, MAX_COORDINATE) && profile.areaType !== undefined &&
        isCastleRef(profile.source) && isInt(profile.commander, 0, MAX_COMMANDER) && isInt(profile.general, 0, 1_000_000) &&
        isInt(profile.preset, 0, SERVER_PRESETS) && isInt(profile.waves, 1, MAX_WAVES) && isInt(profile.times, 1, MAX_TIMES)
    if (!ok)
        return undefined
    const { kingdom, x, y, areaType, source, commander, general, preset, waves, times } = profile
    return { ...profile, key: [kingdom, x, y, areaType, source.kingdom, source.id, commander, general, preset, waves, times].join(":") }
}

function readProfiles(options) {
    const rows = Array.isArray(options?.profiles) ? options.profiles : []
    const profiles = rows.map(readProfile)
    return { profiles: profiles.filter(Boolean), bad: profiles.filter(profile => !profile).length }
}

const protectedTarget = target => target.peaceLeft > 0 || target.noobLeft > 0

/** The checks that need no game read, so a profile they hold costs nothing. */
const BEFORE_LOOK = [
    ["paused", (p) => !p.ready],
    ["done", (p, f) => f.timesSent >= p.times],
    ["dailyLimit", (p, f) => f.sentToday >= f.maxPerDay],
]

const CHECKS = [
    ...BEFORE_LOOK,
    ["noCastle", (p, f) => !f.source || f.source.kingdom !== p.kingdom],
    ["targetUnreadable", (p, f) => !f.target],
    ["targetWrong", (p, f) => !f.target.isPlayer || f.target.own || f.target.areaType !== p.areaType],
    ["targetProtected", (p, f) => protectedTarget(f.target)],
    ["ownProtected", (p, f) => f.ownProtected],
    ["noCommander", (p, f) => (p.commander > 0 || p.general > 0) && !f.commander],
    ["commanderNotListed", (p, f) => p.commander > 0 && !f.commanderListed],
    ["generalNotOwned", (p, f) => p.general > 0 && !f.roster?.has(p.general)],
    ["generalElsewhere", (p, f) => p.general > 0 && f.generalHolder !== undefined && f.commander && f.generalHolder !== f.commander.ID],
    ["presetMissing", (p, f) => p.preset > 0 && !f.presets?.has(p.preset)],
    ["planUnusable", (p, f) => p.preset == 0 && !f.planUsable],
    ["logOnly", (p, f) => f.logOnly],
    ["unconfirmed", (p, f) => !f.confirmed || !CONFIRMED_SCREEN_TYPES.includes(f.target.areaType)],
]

const firstHeld = (checks, profile, facts) => checks.find(([, held]) => held(profile, facts))?.[0]
const holdBeforeLook = (profile, counters) => firstHeld(BEFORE_LOOK, profile, counters)
const verdict = (profile, facts) => firstHeld(CHECKS, profile, facts)

const PRESET_WAVE = preset => ({ kind: "preset", preset })

const armyFor = (profile, modulePlan) => profile.preset == 0 ? modulePlan : {
    mode: "waves",
    waves: {
        kind: "manual",
        waves: Array.from({ length: profile.waves }, () => PRESET_WAVE(profile.preset)),
        ast: Array(SUPPORT_TOOL_SLOTS).fill(null),
        rw: Array(COURTYARD_SLOTS).fill(null),
    },
}

const assignRequest = (commander, playerGeneral) => ({ LID: commander.ID, GID: playerGeneral })
const needsAssign = (commander, playerGeneral) => playerGeneral > 0 && commander.GID !== playerGeneral

module.exports = {
    PLAYER_ATTACK_CONFIRMED, CASTLE_TYPES, CONFIRMED_SCREEN_TYPES, SERVER_PRESETS, MAX_COORDINATE, MAX_COMMANDER, MAX_WAVES, MAX_TIMES, EXCLUDED_KINGDOMS,
    COLUMNS, readProfiles, holdBeforeLook, verdict, armyFor, assignRequest, needsAssign,
}
