const { playerInfo } = require("./ggeBot.js")
const { movementEvents, movements } = require("./protocols.js")

/**
 * An attack ready while one of the plugin's own marches lands on its camp within this long waits for that landing: the
 * game would refuse a cra that comes between the landing and the skip of the wait it starts.
 */
const LANDING_WINDOW_MS = 2000
/** After a landing the plugin waits this long at most for the march home, which brings the camp's new wait. */
const HOME_WAIT_MS = 5000

const keyOf = area => `${area.x}:${area.y}`

/**
 * Keeps a plugin's attacks out of the wait its own landings start on a camp of `type`. The plugin calls `cameHome(camp)`
 * for each march home, once it has begun to skip the camp's wait, and `clear(camp, turn)` just before a `cra` goes out.
 * `skipTarget(camp)` skips the camp's wait, or joins the skip under way (`oneSkipPerCamp`).
 */
function campLandings({ type, kingdomID, skipTarget }) {
    const ownMarch = movement => movement.owner?.ownerID == playerInfo.playerID && movement.targetOwner?.ownerID != playerInfo.playerID
        && movement.kingdomID == kingdomID && movement.targetAttack?.type == type
    /**
     * Camp -> when the last of the plugin's marches on it landed, and when the last march home from it came. "ended"
     * comes up to 10 s after the landing, by when a train's next hit may have landed and turned home.
     */
    const landedAt = new Map(), homeAt = new Map()
    /** Camp -> the waits for its next march home. */
    const homeWaiters = new Map()
    movementEvents.on("ended", movement => {
        if (ownMarch(movement))
            landedAt.set(keyOf(movement.targetAttack), Math.min(Date.now(), movement.arrivesAt))
    })

    function cameHome(camp) {
        const key = keyOf(camp)
        homeAt.set(key, Date.now())
        for (const done of homeWaiters.get(key) ?? [])
            done()
    }

    /**
     * Until when an attack on `camp` should wait for one of the plugin's landings on it: one due within
     * LANDING_WINDOW_MS, or one that ended with no march home seen since, each given HOME_WAIT_MS for its march home.
     * 0 when none is pending. A march home seen at most LANDING_WINDOW_MS before a march's arrival counts as its own.
     */
    function landingPendingUntil(camp, now = Date.now()) {
        const key = keyOf(camp), home = homeAt.get(key) ?? -Infinity
        const landings = movements.filter(march => ownMarch(march) && keyOf(march.targetAttack) == key)
            .map(march => march.arrivesAt).filter(at => at <= now + LANDING_WINDOW_MS && at - LANDING_WINDOW_MS > home)
        if ((landedAt.get(key) ?? -Infinity) > home)
            landings.push(landedAt.get(key))
        return landings.length ? Math.max(...landings) + HOME_WAIT_MS : 0
    }

    /** Resolves at the next march home from the camp `key`, or at `until`. */
    const homeOr = (key, until) => new Promise(resolve => {
        const done = () => {
            clearTimeout(timer)
            homeWaiters.get(key)?.delete(done)
            resolve()
        }
        const timer = setTimeout(done, until - Date.now())
        homeWaiters.set(key, (homeWaiters.get(key) ?? new Set()).add(done))
    })

    /**
     * Whether an attack on `camp` may leave now. With one of the plugin's landings on it pending, or the skip of the
     * last one's wait still under way, it waits, outside the attack queue so other plugins' attacks go on, for the march
     * home and the skip of the wait it brings, and may leave only if the camp is ready then.
     */
    async function clear(camp, turn) {
        if (landingPendingUntil(camp) <= Date.now() && !(camp.extraData[2] > 0))
            return true
        await turn.outsideQueue(async () => {
            for (let until; (until = landingPendingUntil(camp)) > Date.now();)
                await homeOr(keyOf(camp), until)
            await skipTarget(camp)
        }, { unsent: true })
        return !(camp.extraData[2] > 0)
    }

    return { ownMarch, cameHome, clear }
}

module.exports = { campLandings }
