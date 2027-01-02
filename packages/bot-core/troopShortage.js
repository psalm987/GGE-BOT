const { createHash } = require("node:crypto")
const path = require("node:path")
const { namesOf } = require("./itemNames.js")
const { castleName } = require("./towers.js")
const { logFor, notifyOwner } = require("./pluginStatus.js")
const { pluginMemory } = require("./pluginMemory.js")

/** Being short for a while is normal while armies are out, so the owner hears of it once no attack has left for this long. */
const TELL_AFTER_MS = 30 * 60_000
/** A plugin short of troops looks again every 5 minutes. After a longer silence, such as its event ending, a shortage counts from anew. */
const STALE_MS = 15 * 60_000
/** Once one shortage is due, others may join its notice for this long: the slowest plugins look at their troops every 10 minutes. */
const GATHER_MS = 10 * 60_000
/** A shortage this old is told once more, as a lasting one: the only kind that is also emailed. */
const LASTING_MS = 3 * 24 * 60 * 60_000
/** The bot may be off this long, for a restart or a night, without a lasting shortage counting from anew. */
const LASTING_GAP_MS = 24 * 60 * 60_000
/** A shortage is seen every few minutes; what is kept of it is this old at most. */
const KEEP_EVERY_MS = 60 * 60_000
const MOST_ITEMS = 20
const MOST_SHORTAGES = 30

/** Plugin file -> castle id -> its shortage: the castle, what the wave plan lacks, when it began and when it was last seen. */
const shortages = new Map()
/** "<plugin>:<castle id>" -> the day the owner was last told of it. */
const toldOn = new Map()
let gathering = false
const dayOf = time => new Date(time).toISOString().slice(0, 10)
const pluginOf = filename => path.basename(filename, ".js")

const memory = pluginMemory(__filename)
/** "<plugin>:<castle id>" -> when its shortage began, when it was last seen, and whether the owner was told that it lasts. Kept across runs: most restart within 3 days. */
const lasting = new Map(Object.entries(memory.get("lasting") ?? {}))
let keptAt = 0
function keepLasting(now) {
    for (const [id, { seenAt }] of lasting)
        if (now - seenAt > LASTING_GAP_MS)
            lasting.delete(id)
    memory.set("lasting", lasting.size ? Object.fromEntries(lasting) : null)
    keptAt = now
}
function noteLasting(id, now) {
    const before = lasting.get(id)
    const goesOn = before && now - before.seenAt <= LASTING_GAP_MS
    lasting.set(id, goesOn ? { ...before, seenAt: now } : { since: now, seenAt: now, told: false })
    if (!goesOn || now - keptAt >= KEEP_EVERY_MS)
        keepLasting(now)
}

/** The shortages the owner should hear of, all still seen: `long` are 3 days old and not told as such, `fresh` the others that are 30 minutes old and not told today. */
function due(now) {
    const seen = [...shortages].flatMap(([filename, castles]) => [...castles.values()].map(shortage => {
        const plugin = pluginOf(filename)
        return { ...shortage, plugin, id: `${plugin}:${shortage.castle.id}` }
    })).filter(({ seenAt }) => now - seenAt <= STALE_MS)
    const isLong = ({ id }) => !lasting.get(id).told && now - lasting.get(id).since >= LASTING_MS
    return {
        long: seen.filter(isLong).slice(0, MOST_SHORTAGES),
        fresh: seen.filter(shortage => !isLong(shortage) && now - shortage.since >= TELL_AFTER_MS && toldOn.get(shortage.id) != dayOf(now)).slice(0, MOST_SHORTAGES),
    }
}

/** Tells the owner of the shortages `found` in one notice. The runner keeps one notice for each key, so a restart does not tell of the same ones again. */
function tell(found, when, ids, extra) {
    const [first, ...more] = found.map(({ plugin, castle, missing }) => ({ plugin, castle: castleName(castle).slice(0, 100), missing: namesOf(missing.slice(0, MOST_ITEMS)) }))
    const which = createHash("sha256").update(ids.sort().join()).digest("hex").slice(0, 16)
    notifyOwner("troops_short", { ...first, ...more.length && { more }, ...extra }, `troops_short:${when}:${which}`)
}

/** Tells the owner of every shortage that is due: one notice for the lasting ones, one for the others. */
function tellOwner() {
    gathering = false
    const now = Date.now()
    const { long, fresh } = due(now)
    for (const { id } of [...long, ...fresh])
        toldOn.set(id, dayOf(now))
    if (fresh.length > 0)
        tell(fresh, dayOf(now), fresh.map(({ id }) => id))
    if (long.length == 0)
        return
    tell(long, "lasting", long.map(({ id }) => `${id}@${lasting.get(id).since}`), { lasting: true })
    for (const { id } of long)
        lasting.set(id, { ...lasting.get(id), told: true })
    keepLasting(now)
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
    noteLasting(`${pluginOf(filename)}:${castle.id}`, now)
    const { long, fresh } = due(now)
    if (gathering || long.length + fresh.length == 0)
        return
    gathering = true
    setTimeout(tellOwner, GATHER_MS).unref?.()
}

/** The log says a castle is short at most this often, even when attacks leave in between: a line for every look or attack pushed all others out of the kept log. */
const SAY_AGAIN_MS = 60 * 60_000
/** Plugin file, castle id and what it lacks -> when the log last said it. */
const saidAt = new Map()
/** Whether the plugin in `filename` should log that `castle` is short of `lacks`, or of troops in general, which counts as said. */
function shortageIsNews(filename, castle, lacks = "") {
    const shortage = [filename, castle.id, lacks].join()
    if (Date.now() - saidAt.get(shortage) < SAY_AGAIN_MS)
        return false
    saidAt.set(shortage, Date.now())
    return true
}
/** Logs in the name of the plugin in `filename` that `castle` lacks `missing`, the wodIDs its wave plan came up short of, if any. */
function sayPlanShort(filename, castle, missing) {
    if (missing.length > 0 && shortageIsNews(filename, castle, missing.join()))
        logFor(filename, "armyPlanShort", `${namesOf(missing).join(", ")} (${castleName(castle)})`)
}

/** The plugin in `filename` sent an attack. */
function endShortage(filename) {
    shortages.delete(filename)
    const ended = [...lasting.keys()].filter(id => id.startsWith(`${pluginOf(filename)}:`))
    if (ended.length == 0)
        return
    for (const id of ended)
        lasting.delete(id)
    keepLasting(Date.now())
}

module.exports = { noteShortage, endShortage, shortageIsNews, sayPlanShort }
