/**
 * Castles whose troops Auto Station is moving out before an attack, as "kingdom:x:y". The attack engine sends no
 * attack from a locked castle, and opens no attack screen there. Kept apart from the commander pool so the engine needs nothing else to check it.
 */
const locked = new Map()
const key = (kingdomID, x, y) => `${kingdomID}:${x}:${y}`

module.exports = {
    lockCastle(kingdomID, x, y) {
        const castle = key(kingdomID, x, y)
        if (!locked.has(castle))
            locked.set(castle, Promise.withResolvers())
    },
    unlockCastle(kingdomID, x, y) {
        const castle = key(kingdomID, x, y)
        locked.get(castle)?.resolve()
        locked.delete(castle)
    },
    /** The same for one of the account's own castles. */
    isLocked: castle => Boolean(castle?.areaInfo) && locked.has(key(castle.kingdomID, castle.areaInfo.x, castle.areaInfo.y)),
    /** Resolves when the castle is unlocked, at once when it isn't locked. */
    castleUnlocked: async (kingdomID, x, y) => locked.get(key(kingdomID, x, y))?.promise,
    isCastleLocked: (kingdomID, x, y) => locked.has(key(kingdomID, x, y)),
}
