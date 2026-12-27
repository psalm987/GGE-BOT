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

/**
 * Runs `task` with every request it sends, also after a wait, put down to `plugin`, a plugin's name or file; to nobody
 * when undefined. Returns what `task` returns. An event listener added in `task` runs outside it: see keepOwner.
 */
const runAs = (plugin, task) => owner.run(plugin && path.basename(plugin, ".js"), task)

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

/** `task` for a queue, a timer or an event to run later, still put down to the plugin that hands it over now, whoever runs it. */
function keepOwner(task) {
    const handedBy = currentOwner()
    return (...args) => runAs(handedBy, () => task(...args))
}

/** `helper` for plugins to share: what it sends after a wait, when its caller has left the call stack, is still put down to that caller. */
const asCaller = helper => (...args) => keepOwner(helper)(...args)

module.exports = { SHARED_PLUGINS, runAs, currentOwner, keepOwner, asCaller, scriptsOnStack }
