/**
 * The Leveller's list: which towers it levels, in which kingdom and up to which level. The Towers plugins ask it too,
 * so that they leave a tower alone while the Leveller works towards its level.
 */
const { TOP_LEVELS, BASE_LEVELS, towerLevel } = require("./towers.js")

const DEFAULT_LEVEL = 70

/** The kingdom the Leveller works in: the one of its source castle, and the Great Empire until the player picks one. */
const levellerKingdom = options => Number(options.sourceCastle?.kingdom ?? 0)
/** Whether the kingdom has robber baron towers. */
const hasTowers = kingdomID => kingdomID in TOP_LEVELS
/** The level asked for, within what the kingdom's towers can reach. */
const targetLevel = (options, kingdomID) =>
    Math.min(Math.max(Number(options.targetLevel) || DEFAULT_LEVEL, BASE_LEVELS[kingdomID] + 1), TOP_LEVELS[kingdomID])

/** The towers the player listed, in order and each once. */
function listedTowers(options) {
    const towers = new Map()
    for (const row of Array.isArray(options.levelTowers) ? options.levelTowers : [])
        if (Number.isInteger(row?.targetX) && Number.isInteger(row.targetY))
            towers.set(`${row.targetX}:${row.targetY}`, { x: row.targetX, y: row.targetY })
    return [...towers.values()]
}

/** Whether a tower of `kingdomID` is the Leveller's: the Leveller is on, lists it, and it is below the level asked for. */
function levellerHas(plugins, kingdomID, areaInfo) {
    const options = plugins?.attackLeveller
    return Boolean(options?.state) && levellerKingdom(options) == kingdomID && hasTowers(kingdomID) &&
        towerLevel(areaInfo.extraData[1], kingdomID) < targetLevel(options, kingdomID) &&
        listedTowers(options).some(tower => tower.x == areaInfo.x && tower.y == areaInfo.y)
}

module.exports = { DEFAULT_LEVEL, levellerKingdom, hasTowers, targetLevel, listedTowers, levellerHas }
