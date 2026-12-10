const { AreaType } = require("./areaTypes.js")
const { armyOptions, unitOrderOption, supplyOption, horseOption } = require("./army.js")
const { commanderOptions } = require("./commanderOptions.js")

const KIND_OF_AREA = Object.freeze({ [AreaType.capital]: "capital", [AreaType.metropolis]: "metropolis" })

const AREA_OF_KIND = Object.freeze(Object.fromEntries(Object.entries(KIND_OF_AREA).map(([area, kind]) => [kind, Number(area)])))

/**
 * The game command that clears an occupied capital or metropolis, as `{ fields }` merged into the `cra` the army
 * builds. It stays undefined until the operator's trace confirms the attack and occupation commands
 * (docs/protocol/assets.md, "Still open"), and while it is undefined no attack is ever sent.
 */
const CLEAR_COMMAND = undefined

const MAX_TRIES = 3
/** Refusals that say nothing about the capture itself: a busy account, not a refused attack. */
const NOT_A_TRY = new Set(["PLAYER_HAS_PEACE", "TARGET_HAS_PEACE", "NO_MORE_TROOPS", "ATTACK_LIMIT_REACHED", "LORD_IS_USED", "LORD_TAKEN", "CASTLE_LOCKED",
    "TIMED_OUT", "MISSING_UNITS", "CANT_START_NEW_ARMIES"])

const optionDefs = () => [
    { type: "Checkbox", key: "assetLogOnly", default: true },
    { type: "Checkbox", key: "assetProtect", default: true },
    { type: "Number", key: "assetCheckMinutes", min: 1, max: 60, step: 1, unit: "minutes", default: 5, advanced: true },
    { type: "Checkbox", key: "assetWatchCapitals", default: true },
    { type: "Checkbox", key: "assetWatchMetropolises", default: true },
    { type: "CastlePicker", key: "sourceCastle", default: null },
    ...commanderOptions(),
    horseOption(0),
    ...armyOptions({ sides: { left: true, front: true, right: true }, waves: "all", tools: [], unitOrder: "unitOrder", supply: "supply" }),
    unitOrderOption(),
    supplyOption(),
]

const clamp = (value, min, max, fallback) => Number.isFinite(Number(value)) && value !== "" && value !== null ? Math.min(max, Math.max(min, Math.round(Number(value)))) : fallback

function readSettings(options) {
    const stored = options ?? {}
    return {
        logOnly: stored.assetLogOnly !== false,
        protect: stored.assetProtect !== false,
        minutes: clamp(stored.assetCheckMinutes, 1, 60, 5),
        kinds: { capital: stored.assetWatchCapitals !== false, metropolis: stored.assetWatchMetropolises !== false },
        source: stored.sourceCastle ?? null,
    }
}

/**
 * The capitals and metropolises in the castle list. `readable` says the list's own owner field (second among the extra
 * data) is the account's id, which is the only proof that the same field means "owner" in a read of the area's tile.
 * `mergeLedger` keeps it once proven, because the list may show another owner after a capture.
 */
const assetsOf = (castles, kinds, me) => castles.flatMap(castle => {
    const kind = KIND_OF_AREA[castle.areaInfo?.type]
    if (!kind || !kinds[kind])
        return []
    const { x, y, extraData } = castle.areaInfo
    const readable = Number(me) > 0 && Number(extraData?.[1]) === Number(me)
    return [{ key: `${castle.kingdomID}:${x}:${y}`, kind, kingdom: castle.kingdomID, x, y, id: castle.id, name: String(extraData?.[7] ?? ""), readable }]
})

/**
 * The ledger with every asset the castle list holds now added. An asset that left the list stays only while its capture
 * is open, so that capture is not forgotten. One the player gave up or lost unseen, or whose capture is cleared or
 * given up, is dropped, so the next owner of that spot is not reported as a capture.
 */
function mergeLedger(ledger, assets) {
    const listed = new Set(assets.map(asset => asset.key))
    const next = Object.fromEntries(Object.entries(ledger ?? {}).filter(([key, entry]) => listed.has(key) || entry.phase == "captured"))
    for (const asset of assets) {
        const before = next[asset.key] ?? { phase: "ours", episode: 0, tries: 0, attacks: 0 }
        const readable = Boolean(asset.readable || before.readable)
        next[asset.key] = { ...before, ...asset, readable, ...readable && { unreadableSaid: undefined } }
    }
    return next
}

const watched = (ledger, settings) => Object.values(ledger).filter(entry => settings.kinds[entry.kind])

/**
 * Who an area belongs to, from a read of that one tile. Castles list the owner's id second among their extra data, and a
 * capital or metropolis is read the same way; the live trace has not shown one yet, so an id that is not a positive
 * number is "unknown" and decides nothing.
 */
function ownerOf(area, owners, me) {
    const id = Number(area?.extraData?.[1])
    if (!area || !(id > 0))
        return { who: "unknown" }
    if (id == me)
        return { who: "ours", id }
    return { who: "other", id, name: owners?.find(owner => owner.ownerID == id)?.name }
}

function observe(entry, reading, now) {
    if (!entry.readable)
        return entry
    if (reading.who == "ours")
        return entry.phase == "ours" && entry.tries == 0 ? entry : { ...entry, phase: "ours", tries: 0, attacks: 0, said: undefined }
    if (reading.who != "other")
        return entry
    const by = { id: reading.id, name: reading.name }
    if (entry.phase != "ours")
        return { ...entry, by }
    return { ...entry, phase: "captured", episode: entry.episode + 1, capturedAt: now, by, tries: 0, attacks: 0, said: undefined }
}

function decide(entry, ctx) {
    if (entry.phase != "captured")
        return { act: "none" }
    const hold = reason => ({ act: "hold", reason })
    if (ctx.settings.logOnly)
        return hold("logOnly")
    if (!ctx.command)
        return hold("unconfirmed")
    if (ctx.settings.protect && ctx.protectedNow !== false)
        return hold("protected")
    if (!ctx.source)
        return hold("noSource")
    if (!ctx.capLeft)
        return hold("cap")
    return { act: "send", reason: "send" }
}

/** Whether `decide` can reach the protection check. Log only and an unconfirmed command hold first, so the game is not asked then. */
const asksProtection = (entry, ctx) => entry.phase == "captured" && ctx.settings.protect && !ctx.settings.logOnly && Boolean(ctx.command)

function afterAttack(entry, outcome) {
    if (outcome.sent)
        return { ...entry, phase: "cleared", attacks: entry.attacks + 1, said: undefined }
    if (NOT_A_TRY.has(outcome.error))
        return entry
    const tries = entry.tries + 1
    return { ...entry, tries, phase: tries >= MAX_TRIES ? "gaveUp" : entry.phase }
}

const KIND_KEY = Object.freeze({ capital: "assetKindCapital", metropolis: "assetKindMetropolis" })

/** A log line's words for an asset, as separate parts so that the log translates the kind: "capital", " 700:700". */
const assetParts = entry => [KIND_KEY[entry.kind], ` ${entry.x}:${entry.y}`]

/** A log line's words for the army: autofill, or each wave as a game preset or a written plan. Keys translate, the rest shows as is. */
function armyParts(army) {
    if (army.mode != "waves")
        return ["assetArmyAutofill"]
    return ["assetArmyWaves", ...army.waves.waves.flatMap((wave, i) => [...i ? [", "] : [], ...wave.kind == "preset" ? ["assetArmyPreset", ` ${wave.preset}`] : ["assetArmyCustom"]])]
}

module.exports = { KIND_OF_AREA, AREA_OF_KIND, CLEAR_COMMAND, MAX_TRIES, optionDefs, readSettings, assetsOf, mergeLedger, watched, ownerOf, observe, decide, asksProtection, afterAttack, assetParts, armyParts }
