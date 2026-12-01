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
    { type: "Number", key: "assetCheckMinutes", min: 1, max: 60, step: 1, unit: "minutes", default: 5 },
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

const assetsOf = (castles, kinds) => castles.flatMap(castle => {
    const kind = KIND_OF_AREA[castle.areaInfo?.type]
    if (!kind || !kinds[kind])
        return []
    const { x, y, extraData } = castle.areaInfo
    return [{ key: `${castle.kingdomID}:${x}:${y}`, kind, kingdom: castle.kingdomID, x, y, id: castle.id, name: String(extraData?.[7] ?? "") }]
})

/** The ledger with every asset the castle list holds now added. An asset that left the list stays, so its capture is not forgotten. */
function mergeLedger(ledger, assets) {
    const next = { ...ledger }
    for (const asset of assets)
        next[asset.key] = { ...(next[asset.key] ?? { phase: "ours", episode: 0, tries: 0, attacks: 0 }), ...asset }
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
    if (ctx.settings.protect && ctx.protectedNow !== false)
        return hold("protected")
    if (!ctx.source)
        return hold("noSource")
    if (!ctx.capLeft)
        return hold("cap")
    if (ctx.settings.logOnly)
        return hold("logOnly")
    if (!ctx.command)
        return hold("unconfirmed")
    return { act: "send", reason: "send" }
}

function afterAttack(entry, outcome) {
    if (outcome.sent)
        return { ...entry, phase: "cleared", attacks: entry.attacks + 1, said: undefined }
    if (NOT_A_TRY.has(outcome.error))
        return entry
    const tries = entry.tries + 1
    return { ...entry, tries, phase: tries >= MAX_TRIES ? "gaveUp" : entry.phase }
}

function armyLabel(army) {
    if (army.mode != "waves")
        return "autofill"
    return `waves: ${army.waves.waves.map(wave => wave.kind == "preset" ? `preset ${wave.preset}` : "custom").join(", ")}`
}

module.exports = { KIND_OF_AREA, AREA_OF_KIND, CLEAR_COMMAND, MAX_TRIES, optionDefs, readSettings, assetsOf, mergeLedger, watched, ownerOf, observe, decide, afterAttack, armyLabel }
