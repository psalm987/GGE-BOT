const { createHash } = require("node:crypto")
const fs = require("node:fs")
const path = require("node:path")
const { lang, loadItem } = require("./paths.js")
const { itemOf, nameKeyFinder } = require("./gameItems.js")
const { castleName } = require("./towers.js")
const { notifyOwner } = require("./pluginStatus.js")
/** The items file's units, for the names of what a plan lacks. */
const units = loadItem("units")

/** Being short for a while is normal while armies are out, so the owner hears of it once no attack has left for this long. */
const TELL_AFTER_MS = 30 * 60_000
/** A plugin short of troops looks again every 5 minutes. After a longer silence, such as its event ending, a shortage counts from anew. */
const STALE_MS = 15 * 60_000
/** Once one shortage is due, others may join its notice for this long: the slowest plugins look at their troops every 10 minutes. */
const GATHER_MS = 10 * 60_000
const MOST_ITEMS = 20
const MOST_SHORTAGES = 30

/** Plugin file -> castle id -> its shortage: the castle, what the wave plan lacks, when it began and when it was last seen. */
const shortages = new Map()
/** "<plugin>:<castle id>" -> the day the owner was last told of it. */
const toldOn = new Map()
let gathering = false
const dayOf = time => new Date(time).toISOString().slice(0, 10)

/** The items' names in the game's English, with their level, as the logs name rewards. */
function namesOf(wodIDs) {
    const file = path.join(lang, "en.json")
    let english = {}
    try {
        english = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch {
        // The game data is downloaded at boot; without it an item goes by its type.
    }
    const nameKeyOf = nameKeyFinder(english)
    return wodIDs.slice(0, MOST_ITEMS).map(wodID => {
        const unit = units.find(unit => unit.wodID == wodID)
        const item = unit && itemOf(unit, english, nameKeyOf)
        return (item ? item.level ? `${item.name} (level ${item.level})` : item.name : `#${wodID}`).slice(0, 100)
    })
}

/** The shortages the owner should hear of: 30 minutes old, still seen, and not told today. */
function due(now) {
    return [...shortages].flatMap(([filename, castles]) => [...castles.values()].map(shortage => {
        const plugin = path.basename(filename, ".js")
        return { ...shortage, plugin, id: `${plugin}:${shortage.castle.id}` }
    })).filter(({ id, since, seenAt }) => now - since >= TELL_AFTER_MS && now - seenAt <= STALE_MS && toldOn.get(id) != dayOf(now))
}

/** Tells the owner of every shortage that is due, in one notice. */
function tellOwner() {
    gathering = false
    const now = Date.now()
    const found = due(now).slice(0, MOST_SHORTAGES)
    if (found.length == 0)
        return
    for (const { id } of found)
        toldOn.set(id, dayOf(now))
    const [first, ...more] = found.map(({ plugin, castle, missing }) => ({ plugin, castle: castleName(castle).slice(0, 100), missing: namesOf(missing) }))
    // The runner keeps one notice for each key, so a restart does not tell of the same shortages again that day.
    const which = createHash("sha256").update(found.map(({ id }) => id).sort().join()).digest("hex").slice(0, 16)
    notifyOwner("troops_short", { ...first, ...more.length && { more } }, `troops_short:${dayOf(now)}:${which}`)
}

/** The plugin in `filename` can't attack from `castle` for want of troops or tools; `missing` are the wodIDs its wave plan lacked, if it has one. */
function noteShortage(filename, castle, missing = []) {
    const now = Date.now()
    if (!shortages.has(filename))
        shortages.set(filename, new Map())
    const castles = shortages.get(filename)
    const before = castles.get(castle.id)
    const since = before && now - before.seenAt <= STALE_MS ? before.since : now
    castles.set(castle.id, { castle, missing, since, seenAt: now })
    if (gathering || due(now).length == 0)
        return
    gathering = true
    setTimeout(tellOwner, GATHER_MS).unref?.()
}

/** The plugin in `filename` sent an attack. */
const endShortage = filename => shortages.delete(filename)

module.exports = { noteShortage, endShortage }
