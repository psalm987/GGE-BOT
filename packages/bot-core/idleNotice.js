const { statusReports } = require("./pluginStatus.js")
const { SHARED_PLUGINS } = require("./requestOwner.js")

/** A reason has to last this long before the log gives it: an attack that waits for one commander is no news. */
const SETTLE_MS = 2 * 60_000
/** The log gives a module the same reason at most this often, however many attacks leave in between. */
const SAY_AGAIN_MS = 60 * 60_000
/** Every module has to wait this long before the log says that the whole bot is idle. */
const QUIET_MS = 10 * 60_000
/** "waiting" statuses that say by themselves that the module's armies or carts are out. */
const OUT = new Set(["statusTowersAllOut", "statusSendResourcesOnTheWay"])
/** "running" statuses of a module that only keeps watch. Alone, they don't make a bot busy. */
const WATCHING = new Set(["statusStationWatching"])
/** Statuses set right beside a log line that gives the same reason, or that only point to the log. */
const LOGGED_ALREADY = new Set([
    "statusAttacksRest", "statusAttacksStopped", "statusBerimondEventOver", "statusBerimondFailed", "statusBerimondTowerTooStrong",
    "statusBerimondTowersDone", "statusBerimondTwoRefusals", "statusBerimondWaveOneSmall", "statusBuildBlocked", "statusCampNoTroops",
    "statusCampPlanShort", "statusEventShopsNothing", "statusPlayerAttackHeld", "statusRiftLevelRewards", "statusRiftNoBoss",
    "statusRiftPortalNotFound", "statusStationUnprotected", "statusStormClosing", "statusTowersNoTroops", "statusWheelSpinNoTickets",
])

/** A status as a log part: logText.js and the web app fill its values into the sentence. */
const reasonOf = ({ reasonKey, params }) => ({ key: reasonKey, params })
const isNews = ({ state, reasonKey }) => state != "running" && reasonKey && !reasonKey.endsWith("Starting") && !LOGGED_ALREADY.has(reasonKey)

/**
 * Puts in the log why a module does nothing, for every module that reports a status, so that a player never has to
 * guess: `log(plugin, level, parts)` writes one line in the plugin's name. When all of them wait, one more line, in the
 * name of ggeBot, says that the bot is idle, with each module's reason. It is not idle while `marchesOut()`: a module that
 * waits for troops in a castle has usually sent them, and goes on when they are back.
 */
function logIdleReasons(log, marchesOut = () => false) {
    /** Plugin -> its last status. */
    const last = new Map()
    /** Plugin -> the timer that will log its status. */
    const settling = new Map()
    /** Plugin and reason -> when the log last gave it. */
    const saidAt = new Map()

    function settle(plugin, before, status) {
        // New values in the same sentence, such as the minutes left, are the same reason.
        if (before?.reasonKey === status.reasonKey && before?.state === status.state)
            return
        clearTimeout(settling.get(plugin))
        if (!isNews(status))
            return
        const timer = setTimeout(() => {
            const said = `${plugin} ${status.reasonKey}`
            if (Date.now() - saidAt.get(said) < SAY_AGAIN_MS)
                return
            saidAt.set(said, Date.now())
            const now = last.get(plugin)
            log(plugin, now.state == "waiting" ? 0 : 1, [reasonOf(now)])
        }, SETTLE_MS)
        timer.unref?.()
        settling.set(plugin, timer)
    }

    let quiet, told = false
    const modules = () => [...last].filter(([plugin]) => !SHARED_PLUGINS.has(plugin))
    const waiting = () => modules().filter(([, status]) => status.state != "running")
    const busy = () => modules().some(([, { state, reasonKey }]) => state == "running" ? !WATCHING.has(reasonKey) : OUT.has(reasonKey))
    function watchBot() {
        if (busy() || waiting().length == 0) {
            clearTimeout(quiet)
            quiet = undefined
            told = false
            return
        }
        if (quiet || told)
            return
        quiet = setTimeout(() => {
            quiet = undefined
            if (marchesOut()) {
                watchBot()
                return
            }
            told = true
            log("ggeBot", 0, ["botIdle", ...waiting().flatMap(([plugin, status]) => [" ", plugin, ": ", ...status.reasonKey ? [reasonOf(status)] : ["-"]])])
        }, QUIET_MS)
        quiet.unref?.()
    }

    statusReports.on("report", ({ plugin, ...status }) => {
        const before = last.get(plugin)
        last.set(plugin, status)
        settle(plugin, before, status)
        watchBot()
    })
}

module.exports = { logIdleReasons }
