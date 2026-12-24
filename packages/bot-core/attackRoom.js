/**
 * Learns how much an attack may hold from the game's "too many" refusals. The game never says how many too many, so a
 * refused attack goes again a little smaller, and what the game then takes is the limit for the next attacks like it.
 * Pure but for the clock: plugins/attack/attack.js sends, and keeps `limits` in its plugin memory.
 */

/** What each refusal is about. The game's text for 313 is "too many units on one flank", so limits are per side. */
const LEARNS_FROM = Object.freeze({ TOO_MANY_TOOLS: "tools", ATTACK_TOO_MANY_UNITS: "units", ATTACK_TOO_MANY_UNIT_TYPES: "types" })
/** What each try takes off a side, in percent of what it held: a side of 40 goes to 39, 37, 34 and 28. */
const CUT_STEPS = Object.freeze([2, 4, 8, 16])
/** A limit is forgotten after this: a player's bonuses change, and a limit learned too low should not stay. */
const KEPT_MS = 24 * 60 * 60_000
/** The most limits kept, newest first, so they fit the plugin memory's cap. */
const MAX_LIMITS = 100

const held = slot => slot?.[0] > 0 ? Number(slot[1]) || 0 : 0
const total = slots => (slots ?? []).reduce((sum, slot) => sum + held(slot), 0)

/** The sides a refusal of `kind` is about, as `[side, slots]`, the same side of every wave under one name. */
function sidesOf(attackInfo, kind) {
    const slots = kind == "tools" ? "T" : "U"
    const sides = (attackInfo.A ?? []).flatMap(wave => [["flank", wave.L?.[slots]], ["front", wave.M?.[slots]], ["flank", wave.R?.[slots]]])
    return kind == "tools" ? sides : [...sides, ["courtyard", attackInfo.RW]]
}

function empty(slot) {
    slot[0] = -1
    slot[1] = 0
}

/** Takes what is over `limit` off a side, its last slots first. Returns how much. */
function trimSide(slots, limit) {
    let over = Math.max(0, total(slots) - limit)
    const cut = over
    for (const slot of [...slots ?? []].reverse()) {
        const less = Math.min(over, held(slot))
        if (less <= 0)
            continue
        slot[1] -= less
        over -= less
        if (slot[1] <= 0)
            empty(slot)
    }
    return cut
}

/** The troop types of an attack with how many of each it sends, most first. */
function typesOf(attackInfo) {
    const counts = new Map()
    for (const [, slots] of sidesOf(attackInfo, "types"))
        for (const slot of slots ?? [])
            if (held(slot))
                counts.set(slot[0], (counts.get(slot[0]) ?? 0) + held(slot))
    return [...counts].sort((a, b) => b[1] - a[1])
}

/** Holds `attackInfo` to one learned `limit`. Returns how many troops or tools that took off. */
function trim(attackInfo, kind, limit) {
    if (kind != "types")
        return sidesOf(attackInfo, kind).reduce((cut, [side, slots]) => cut + trimSide(slots, limit[side] ?? Infinity), 0)
    const dropped = new Map(typesOf(attackInfo).slice(limit.types ?? Infinity))
    for (const [, slots] of sidesOf(attackInfo, kind))
        for (const slot of slots ?? [])
            if (dropped.has(slot[0]))
                empty(slot)
    return [...dropped.values()].reduce((sum, n) => sum + n, 0)
}

/** The limit a refused attack leaves: what it held, less the step for this try. */
function lowered(attackInfo, kind, step) {
    if (kind == "types")
        return { types: Math.max(1, typesOf(attackInfo).length - 1) }
    const limit = {}
    for (const [side, slots] of sidesOf(attackInfo, kind))
        limit[side] = Math.max(limit[side] ?? 0, total(slots))
    return Object.fromEntries(Object.entries(limit).filter(([, most]) => most > 0)
        .map(([side, most]) => [side, Math.max(1, most - Math.ceil(most * CUT_STEPS[step] / 100))]))
}

/** Troop limits depend on the commander's equipment, tool limits don't. */
const keyOf = (kind, { kingdom, level }, attackInfo) => [kind, kingdom, level ?? "", ...kind == "tools" ? [] : [attackInfo.LID]].join(":")

/** `limits` are those kept from the last run, and `save(limits)` keeps them. */
function createAttackRoom({ limits = {}, save = () => {}, now = Date.now } = {}) {
    const known = new Map(Object.entries(limits))
    const limitFor = key => {
        const limit = known.get(key)
        return limit?.until > now() ? limit : undefined
    }
    function keep(key, limit) {
        known.delete(key)
        known.set(key, { ...limit, until: now() + KEPT_MS })
        const fresh = [...known].filter(([, { until }]) => until > now()).slice(-MAX_LIMITS)
        known.clear()
        fresh.forEach(([k, v]) => known.set(k, v))
        save(Object.fromEntries(known))
    }

    return {
        /** Holds an attack to what was learned for its target's kingdom and `level`. Returns how much that took off. */
        fit(attackInfo, where) {
            return Object.values(LEARNS_FROM).reduce((cut, kind) => {
                const limit = limitFor(keyOf(kind, where, attackInfo))
                return limit ? cut + trim(attackInfo, kind, limit) : cut
            }, 0)
        },
        /**
         * Learns from the game refusing `attackInfo` with `error` on try `tries` (0 first) and makes the attack smaller.
         * True means it may go again. False means the refusal is about something else, nothing is left to take off, or
         * every step was refused: then size isn't the cause, so the limit is dropped and not tried again that day.
         */
        refused(error, attackInfo, where, tries) {
            const kind = LEARNS_FROM[error]
            if (!kind)
                return false
            const key = keyOf(kind, where, attackInfo)
            if (limitFor(key)?.notSize)
                return false
            if (tries >= CUT_STEPS.length) {
                keep(key, { notSize: true })
                return false
            }
            const limit = lowered(attackInfo, kind, tries)
            if (trim(attackInfo, kind, limit) == 0)
                return false
            keep(key, limit)
            return true
        },
    }
}

module.exports = { createAttackRoom, LEARNS_FROM }
