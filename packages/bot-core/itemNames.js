const fs = require("node:fs")
const path = require("node:path")
const { isMainThread } = require("node:worker_threads")
const paths = require("./paths.js")
const { itemOf, nameKeyFinder } = require("./gameItems.js")

/** The items file's units. Only a bot names items; the main thread, which reads plugin options before the game data is there, needs none. */
let units = []
try {
    if (!isMainThread)
        units = paths.loadItem("units")
} catch (error) {
    console.debug("unitsUnreadable", String(error?.message ?? error))
}

/** The items file's row of a unit or tool, or undefined. */
const unitOf = wodID => units.find(unit => unit.wodID == wodID)

/** The items' names in the game's English, with their level, as the logs name rewards. One the game data lacks reads `#` and its wodID. */
function namesOf(wodIDs) {
    let english = {}
    try {
        english = JSON.parse(fs.readFileSync(path.join(paths.lang, "en.json"), "utf8"))
    } catch {
        // The game data is downloaded at boot; without it an item goes by its type or its number.
    }
    const nameKeyOf = nameKeyFinder(english)
    return wodIDs.map(wodID => {
        const unit = unitOf(wodID)
        const item = unit && itemOf(unit, english, nameKeyOf)
        return (item ? item.level ? `${item.name} (level ${item.level})` : item.name : `#${wodID}`).slice(0, 100)
    })
}

module.exports = { namesOf, unitOf }
