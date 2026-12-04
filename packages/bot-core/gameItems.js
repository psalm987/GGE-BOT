/**
 * Which game items a player sees as one item, and which items are versions of one. The runner publishes the pickers'
 * catalog with these rules (apps/runner/src/game-items.ts) and Recruit and tools orders by them, so a saved item and
 * the item a bot orders always come from the same reading of the items file.
 */

/** Support tools take slot type 10; a banner is whatever has a glory bonus; a tool is a plain attack or defence one. */
function kindOf(unit) {
    if (unit.role === "melee" || unit.role === "ranged")
        return "troop"
    if (String(unit.slotTypes ?? "").split(",").includes("10"))
        return "supportTool"
    if (Number(unit.fameBonus) > 0)
        return "banner"
    if (unit.typ === "Attack" || unit.typ === "Defence")
        return "tool"
    return null
}

const isUnit = unit => Number.isInteger(unit?.wodID) && typeof unit?.type === "string" && unit.type !== ""

const numberOrNull = value => {
    const n = Number(value)
    return value === undefined || value === "" || !Number.isFinite(n) ? null : n
}

/** The game's name keys don't always share a unit type's case: "ScaleBoundGuardian" is named by "ScaleboundGuardian_name". */
function nameKeyFinder(english) {
    const byLowerCase = new Map(Object.keys(english).filter(key => key.endsWith("_name")).map(key => [key.toLowerCase(), key]))
    return type => [`${type}_name`, `${type[0].toLowerCase()}${type.slice(1)}_name`].find(key => key in english)
        ?? byLowerCase.get(`${type}_name`.toLowerCase()) ?? `${type}_name`
}

/** A unit as a picker names it, `{ id, kind, nameKey, name, level }`, or null when no picker offers it. */
function itemOf(unit, english, nameKeyOf) {
    const kind = kindOf(unit)
    if (!kind)
        return null
    const nameKey = nameKeyOf(unit.type)
    return { id: unit.wodID, kind, nameKey, name: english[nameKey] ?? unit.type, level: numberOrNull(unit.level) }
}

/** Jade tools carry their tier as the last digit of the type's second comment; battleground tools are the Maya copies of workshop defence tools. */
function specialOf({ comment1, comment2 }) {
    const tier = /(\d)$/.exec(String(comment2 ?? "").trim())
    if (String(comment1 ?? "").includes("Jade") && tier)
        return { kind: "jade", tier: Number(tier[1]) }
    return String(comment1 ?? "").trim() === "Battleground" ? { kind: "battleground" } : null
}

/** Items that share this key look the same in a picker: kind, name and level, where level 0 and no level are the same. */
const sameItemKey = item => `${item.kind}\0${item.name}\0${item.level ?? 0}`

/**
 * Each item that a later version replaces, mapped to its highest version. Versions share a kind, name and level, and
 * each later one names the one before as its `downgradeWodID`. A Jade or battleground tool is never a version, and a
 * chain that forks or loops hides nothing. `entries` are `{ unit, item }` with the item as `itemOf` gives it.
 */
function latestVersionsOf(entries) {
    const latest = new Map()
    for (const group of Map.groupBy(entries, ({ item }) => sameItemKey(item)).values()) {
        const versions = group.filter(e => !specialOf(e.unit))
        const upgrades = Map.groupBy(versions, e => numberOrNull(e.unit.downgradeWodID))
        const soleUpgradeOf = id => upgrades.get(id)?.length === 1 ? upgrades.get(id)[0].item.id : undefined
        for (const { item: { id } } of versions) {
            let top = id
            for (const seen = new Set(); soleUpgradeOf(top) !== undefined && !seen.has(top); top = soleUpgradeOf(top))
                seen.add(top)
            if (top !== id)
                latest.set(id, top)
        }
    }
    return latest
}

/**
 * Every version of each item that has more than one, earliest first, by the wodID of each version. `english` is the
 * game's English strings (`lang/en.json`), which name the items as the runner names them.
 */
function versionGroups(units, english = {}) {
    const nameKeyOf = nameKeyFinder(english)
    const entries = units.filter(isUnit).flatMap(unit => {
        const item = itemOf(unit, english, nameKeyOf)
        return item ? [{ unit, item }] : []
    })
    const latest = latestVersionsOf(entries)
    const downOf = new Map(entries.map(({ unit }) => [unit.wodID, numberOrNull(unit.downgradeWodID)]))
    const groups = new Map()
    for (const top of new Set(latest.values())) {
        const group = [top]
        for (let id = downOf.get(top); latest.get(id) === top; id = downOf.get(id))
            group.unshift(id)
        for (const id of group)
            groups.set(id, group)
    }
    return groups
}

module.exports = { kindOf, isUnit, nameKeyFinder, itemOf, specialOf, sameItemKey, latestVersionsOf, versionGroups }
