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
const MOST_ITEMS = 20

/** Plugin file -> castle id -> its shortage: when it began, when it was last seen, and whether the owner was told. */
const shortages = new Map()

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

/** The plugin in `filename` can't attack from `castle` for want of troops or tools; `missing` are the wodIDs its wave plan lacked, if it has one. */
function noteShortage(filename, castle, missing = []) {
    const now = Date.now()
    if (!shortages.has(filename))
        shortages.set(filename, new Map())
    const castles = shortages.get(filename)
    let shortage = castles.get(castle.id)
    if (!shortage || now - shortage.seenAt > STALE_MS)
        castles.set(castle.id, shortage = { since: now, told: false })
    shortage.seenAt = now
    if (shortage.told || now - shortage.since < TELL_AFTER_MS)
        return
    shortage.told = true
    const plugin = path.basename(filename, ".js")
    // The runner keeps one notice for each key, so a restart or a second shortage tells it once a day at most.
    notifyOwner("troops_short", { plugin, castle: castleName(castle).slice(0, 100), missing: namesOf(missing) },
        `troops_short:${plugin}:${castle.id}:${new Date(now).toISOString().slice(0, 10)}`)
}

/** The plugin in `filename` sent an attack. */
const endShortage = filename => shortages.delete(filename)

module.exports = { noteShortage, endShortage }
