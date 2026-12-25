const { AsyncLocalStorage } = require("node:async_hooks")
const path = require("node:path")
const { getCallSites } = require("node:util")
const { workerData } = require("node:worker_threads")

/** Plugins every bot runs, which other plugins send through: never named as the owner. */
const SHARED_PLUGINS = new Set(["attack", "commander", "skips", "misc", "ggeTracker"])

/**
 * The plugin the running code sends requests for. The call stack can't always say: attacks go out from the shared
 * attack.js, and a queued task runs when whoever queued it has left the stack.
 */
const owner = new AsyncLocalStorage()

/** Runs `task` with every request it sends, also after a wait, put down to `plugin`; to nobody when undefined. Returns what `task` returns. */
const runAs = (plugin, task) => owner.run(plugin, task)

/** The scripts on the call stack by name, nearest first, without the two that every request passes through. */
const scriptsOnStack = () => getCallSites(30).map(site => site.scriptName)
    .filter(file => file && !file.startsWith("node:"))
    .map(file => path.basename(file).replace(/\.[cm]?js$/, ""))
    .filter(name => name != "ggeBot" && name != "requestOwner")

/** The plugin named by the runAs this code runs in, else the nearest plugin on the call stack, else undefined. */
function currentOwner() {
    const plugins = workerData?.plugins ?? {}
    return owner.getStore() ?? scriptsOnStack().find(name => Object.hasOwn(plugins, name) && !SHARED_PLUGINS.has(name))
}

/** `task` for a queue to run later, still put down to the plugin that queues it now, whoever's turn runs the queue. */
function keepOwner(task) {
    const queuedBy = currentOwner()
    return (...args) => runAs(queuedBy, () => task(...args))
}

module.exports = { runAs, currentOwner, keepOwner, scriptsOnStack }
