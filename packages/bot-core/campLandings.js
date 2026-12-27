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
 * Keeps a plugin's attacks out of the wait its own landings start on a camp of `type`. The plugin calls
 * `cameHome(march)` for each march home, once it has begun to skip the camp's wait, and `clear(camp, turn)` just before a `cra` goes out.
 * `skipTarget(camp)` skips the camp's wait, or joins the skip under way (`oneSkipPerCamp`).
 */
function campLandings({ type, kingdomID, skipTarget }) {
    const ownMarch = movement => movement.owner?.ownerID == playerInfo.playerID && movement.targetOwner?.ownerID != playerInfo.playerID
        && movement.kingdomID == kingdomID && movement.targetAttack?.type == type
    /**
     * The marches whose army has turned home. Each landing waits for its own: two armies can land within a tenth of a
     * second, and the first one's march home says nothing of the wait the second starts.
     */
    const turnedHome = new WeakSet()
    /** Marches off the list with no march home seen yet, and when each landed. "ended" can come 10 s after that. */
    let ended = []
    /** Camp -> the last march home and the last attack let go, with the wait the camp had then. For `sawAt` only. */
    const lastHome = new Map(), lastCleared = new Map()
    /** Camp -> the waits for its next march home. */
    const homeWaiters = new Map()
    movementEvents.on("ended", movement => {
        if (ownMarch(movement))
            ended = [...ended.filter(({ at }) => at + HOME_WAIT_MS > Date.now()), { march: movement, at: Math.min(Date.now(), movement.arrivesAt) }]
    })

    /** The landings on the camp `key`, done or due within LANDING_WINDOW_MS, whose march home has not come, first to last. */
    const landingsWithoutHome = (key, now) => [...ended, ...movements.filter(ownMarch).map(march => ({ march, at: march.arrivesAt }))]
        .filter(({ march, at }) => keyOf(march.targetAttack) == key && at <= now + LANDING_WINDOW_MS && !turnedHome.has(march))
        .sort((a, b) => a.at - b.at)

    /** A march home belongs to the landing of its commander. One that names none counts for the first landing without one. */
    function cameHome(home) {
        const camp = home.sourceAttack, key = keyOf(camp), lordID = home.lord?.lordID
        const landing = landingsWithoutHome(key, Date.now())
            .find(({ march }) => march.lord?.lordID === lordID || !Number.isFinite(lordID) || !Number.isFinite(march.lord?.lordID))
        if (landing)
            turnedHome.add(landing.march)
        lastHome.set(key, { at: Date.now(), wait: camp.extraData[2] })
        for (const done of homeWaiters.get(key) ?? [])
            done()
    }

    /**
     * Until when an attack on `camp` should wait for one of the plugin's landings on it: one due within
     * LANDING_WINDOW_MS, or one done with no march home seen, each given HOME_WAIT_MS for its march home. 0 when there
     * is none.
     */
    function landingPendingUntil(camp, now = Date.now()) {
        const last = landingsWithoutHome(keyOf(camp), now).at(-1)
        return last ? last.at + HOME_WAIT_MS : 0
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
        const letGo = steppedOut => {
            if (camp.extraData[2] > 0)
                return false
            lastCleared.set(keyOf(camp), { at: Date.now(), wait: camp.extraData[2], steppedOut })
            return true
        }
        if (landingPendingUntil(camp) <= Date.now() && letGo(false))
            return true
        await turn.outsideQueue(async () => {
            for (let until; (until = landingPendingUntil(camp)) > Date.now();)
                await homeOr(keyOf(camp), until)
            await skipTarget(camp)
        }, { unsent: true })
        return letGo(true)
    }

    /**
     * What this knew of `camp`, for the log of an attack the game refused although `clear` let it go: that decision, the
     * last march home, and the arrival of each own march on the camp still listed. Times are ms from now, waits seconds.
     */
    function sawAt(camp, now = Date.now()) {
        const key = keyOf(camp), fromNow = seen => seen && { ...seen, at: seen.at - now }
        return {
            cleared: fromNow(lastCleared.get(key)), home: fromNow(lastHome.get(key)), wait: camp.extraData[2],
            marches: movements.filter(march => ownMarch(march) && keyOf(march.targetAttack) == key).map(march => march.arrivesAt - now),
        }
    }

    return { ownMarch, cameHome, clear, sawAt }
}

module.exports = { campLandings }
