const { parentPort } = require("node:worker_threads")
const { EventEmitter } = require("node:events")
const path = require("node:path")
const ActionType = require("./actions.json")

/** The last report sent for each plugin. The commander pool reports for a plugin too, so every reporter of a plugin shares it. */
const lastSent = new Map()
/** Emits "report" with each status report sent, for idleNotice.js, and "log" with a line of logFor, for ggeBot.js. */
const statusReports = new EventEmitter()

/**
 * The status reporter for the plugin in `filename`, for the status pill in its settings dialog:
 * `reportStatus(state, reasonKey, params)` with state "running", "waiting", "stopped" or "error", and reasonKey a
 * bot-locale key whose {{placeholders}} come from params. A report equal to the plugin's last one sends nothing.
 */
function statusReporter(filename) {
    const plugin = path.basename(filename, ".js")
    return (state, reasonKey = null, params = {}) => {
        const report = { plugin, state, reasonKey, params }
        const sent = JSON.stringify(report)
        if (sent === lastSent.get(plugin))
            return
        lastSent.set(plugin, sent)
        parentPort.postMessage([ActionType.PluginStatus, report])
        statusReports.emit("report", report)
    }
}

/** Logs a warning in the name of the plugin in `filename`, from a helper it shares with others: console names the script that calls it. */
const logFor = (filename, ...parts) => statusReports.emit("log", path.basename(filename, ".js"), 1, parts)

/**
 * Asks the runner to tell the account's owner, in the bell and by email if they chose it: a BotNotice from
 * @gge/contracts. `key` names the one event, so the same key twice notifies once.
 */
function notifyOwner(kind, data, key) {
    parentPort.postMessage([ActionType.Notify, { kind, data, key }])
}

const finished = new Set()
/**
 * The plugin in `filename` is done until its event comes round again: "done" with all it can do, or "eventOver". The
 * runner switches it off in the account's settings and tells the owner. Only a plugin its catalog marks `eventOnly` may
 * do this; the runner ignores others.
 */
function finishPlugin(filename, reason = "done") {
    const plugin = path.basename(filename, ".js")
    if (finished.has(plugin))
        return
    finished.add(plugin)
    parentPort.postMessage([ActionType.PluginFinished, { plugin, reason }])
}

/**
 * Tells the runner what the bot just did, for the live map's feed: a BotActionReport from @gge/contracts, such as
 * `reportAction(__filename, "recalled", { castle })`. Call it just before the log line that tells of it, from the
 * script `filename` that writes that line: the runner links the action to that script's next line.
 */
function reportAction(filename, kind, details) {
    parentPort.postMessage([ActionType.BotAction, { kind, tag: path.basename(filename, ".js"), at: Date.now(), dryRun: false, ...details }])
}

module.exports = { statusReports, logFor, statusReporter, notifyOwner, finishPlugin, reportAction }
