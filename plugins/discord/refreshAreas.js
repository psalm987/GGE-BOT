if (require('node:worker_threads').isMainThread)
    return module.exports = { hidden: true }

const { ClientCommands } = require("../../protocols")

const areasPerRefresh = 2

/**
 * Rechecks a few expired areas per call, longest unchecked first, so that a full
 * map of them cannot use up the request limit shared with the attack plugins.
 * @param {function(object): number} getKingdomID
 */
module.exports = getKingdomID => {
    const lastTried = new WeakMap()
    const lastChecked = areaInfo => lastTried.get(areaInfo) ?? areaInfo.timeSinceRequest
    let refreshing = false

    return async expiredAreas => {
        if (refreshing)
            return

        refreshing = true
        try {
            const oldest = [...expiredAreas].sort((a, b) => lastChecked(a) - lastChecked(b)).slice(0, areasPerRefresh)
            for (const areaInfo of oldest) {
                lastTried.set(areaInfo, Date.now())
                await ClientCommands.preSpyInfo(areaInfo.x, areaInfo.y, getKingdomID(areaInfo))
            }
        }
        catch (e) {
            console.warn(e)
        }
        finally {
            refreshing = false
        }
    }
}
