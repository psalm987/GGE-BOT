const { AreaType } = require("./areaTypes.js")

/** Places further than this from every castle of the account, in tiles on either axis, aren't kept. */
const REACH = 60
/** The most places `near` names in one kingdom. The cap of the app's schema, READ_BACK_MAX_SEEN. */
const MAX_SEEN = 30
/** A place no reply has shown for this long is forgotten, as camps move on and events end. */
const FORGET_MS = 12 * 60 * 60_000
const KNOWN_TYPES = new Set(Object.values(AreaType))

/**
 * The targets and other players' castles the bot came across near the account's castles, from the map replies (`gaa`) its
 * plugins ask for anyway. It asks the game for nothing itself.
 */
function createSeenPlaces() {
    /** `kingdom:x:y` to the place, how far it is from the nearest castle and when it was last seen. */
    const places = new Map()
    return {
        /** A map reply's areas. One that no longer holds a known place, or holds the account's own castle, clears its tile. */
        note(kingdom, areas, castles, now = Date.now()) {
            const homes = castles.filter(castle => castle.kingdomID == kingdom && castle.areaInfo).map(castle => castle.areaInfo)
            for (const { type, x, y } of areas) {
                const distance = Math.min(...homes.map(home => Math.max(Math.abs(home.x - x), Math.abs(home.y - y))))
                const key = `${kingdom}:${x}:${y}`
                if (KNOWN_TYPES.has(type) && distance > 0 && distance <= REACH)
                    places.set(key, { place: { kingdom, type, x, y }, distance, seenAt: now })
                else
                    places.delete(key)
            }
        },

        /** The places nearest the account's castles, at most MAX_SEEN in each kingdom. */
        near(now = Date.now()) {
            for (const [key, { seenAt }] of places)
                if (now - seenAt > FORGET_MS)
                    places.delete(key)
            const inKingdom = new Map()
            return [...places.values()].sort((a, b) => a.distance - b.distance).flatMap(({ place }) => {
                const count = (inKingdom.get(place.kingdom) ?? 0) + 1
                inKingdom.set(place.kingdom, count)
                return count <= MAX_SEEN ? [place] : []
            })
        },
    }
}

module.exports = { createSeenPlaces, MAX_SEEN, REACH, FORGET_MS }
