/**
 * What Auto Station lets attacks do from each castle under attack, as "kingdom:x:y". The attack engine asks here before
 * an attack looks at a target, opens a screen or leaves. Kept apart from the commander pool so the engine needs nothing
 * else to check it.
 *
 * @typedef {{ kind: "moving" }} Moving the troops are leaving, or about to: no attack leaves
 * @typedef {{ kind: "away", until: () => number, stays: () => Map<number, number> | undefined }} Away the troops are out.
 *   An attack may take what `stays` leaves, and must be home after `until`. `stays` is how many of each soldier must
 *   stay, or undefined when no soldier is to spare
 * @typedef {{ kind: "home", from: () => number, until: () => number }} Home the troops leave later: no attack may come
 *   home between `from` and `until`, when it would find the others gone and the enemy landing
 */
/** @type {Map<string, (Moving | Away | Home) & { changed: PromiseWithResolvers<void> }>} */
const guards = new Map()
/** How often each castle's troops were moved out: an army planned before a move names troops that may be gone. */
const moves = new Map()
const key = (kingdomID, x, y) => `${kingdomID}:${x}:${y}`
const keyOf = castle => key(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y)

/** The soldiers taken off a castle's unit count while an attack is planned, so that the plan leaves them home. */
let heldBack = []
function release(isHeld) {
    for (const { castle, inventory, units } of heldBack.filter(isHeld))
        // A newer castle list has counted them again.
        if (castle.unitInventory === inventory)
            units.forEach(([unit, amount]) => unit.amount += amount)
    heldBack = heldBack.filter(held => !isHeld(held))
}

function guardCastle(kingdomID, x, y, guard) {
    const castle = key(kingdomID, x, y)
    const before = guards.get(castle)
    if (before?.kind == guard?.kind)
        return
    if (guard)
        guards.set(castle, { ...guard, changed: Promise.withResolvers() })
    else
        guards.delete(castle)
    if (guard?.kind == "moving") {
        moves.set(castle, (moves.get(castle) ?? 0) + 1)
        release(held => keyOf(held.castle) == castle)
    }
    before?.changed.resolve()
}

const isMoving = (kingdomID, x, y) => guards.get(key(kingdomID, x, y))?.kind == "moving"
function isCastleLocked(kingdomID, x, y) {
    const guard = guards.get(key(kingdomID, x, y))
    return guard?.kind == "moving" || guard?.kind == "away" && !guard.stays()
}

module.exports = {
    guardCastle,
    lockCastle: (kingdomID, x, y) => guardCastle(kingdomID, x, y, { kind: "moving" }),
    unlockCastle: (kingdomID, x, y) => guardCastle(kingdomID, x, y),
    isMoving,
    /** Whether no attack may leave: the troops are moving out, or are out with none to spare. */
    isCastleLocked,
    /** Whether skips must not be spent on this castle's targets: its attacks may be refused for as long as the troops are out. */
    isLocked: castle => Boolean(castle?.areaInfo) && ["moving", "away"].includes(guards.get(keyOf(castle))?.kind),
    /** Resolves when the castle's guard changes or ends, at once when it has none. */
    castleUnlocked: async (kingdomID, x, y) => guards.get(key(kingdomID, x, y))?.changed.promise,
    movesOf: (kingdomID, x, y) => moves.get(key(kingdomID, x, y)) ?? 0,
    /**
     * Whether an attack home between `trip.soonest` and `trip.latest` would come back at a bad time. With no `trip`
     * known it is refused only while the troops are out.
     */
    refusesReturn(kingdomID, x, y, trip) {
        const guard = guards.get(key(kingdomID, x, y))
        if (!guard || guard.kind == "moving" || guard.until() <= Date.now())
            return false
        if (!trip)
            return guard.kind == "away"
        return trip.soonest < guard.until() && (guard.kind == "away" || trip.latest > guard.from())
    },
    /** Takes the soldiers that must stay home off the unit count of `castle` until `releaseHeldBack`. */
    holdBack(castle) {
        release(held => held.castle == castle)
        const guard = castle?.areaInfo && guards.get(keyOf(castle))
        const stays = guard?.kind == "away" ? guard.stays() : undefined
        if (!stays)
            return
        const units = castle.unitInventory.filter(unit => stays.get(unit.unitInfo?.wodID) > 0).map(unit => [unit, stays.get(unit.unitInfo.wodID)])
        units.forEach(([unit, amount]) => unit.amount -= amount)
        heldBack.push({ castle, inventory: castle.unitInventory, units })
    },
    releaseHeldBack: () => release(() => true),
}
