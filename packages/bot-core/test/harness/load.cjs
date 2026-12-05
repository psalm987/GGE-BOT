const path = require("node:path")
const Module = require("node:module")
const { EventEmitter } = require("node:events")

const repo = path.resolve(__dirname, "..", "..")

function fakeBot(overrides = {}) {
    const xtHandler = new EventEmitter()
    const sent = []
    const pending = []
    const bot = {
        xtHandler,
        events: new EventEmitter(),
        stopping: () => false,
        status: {},
        playerInfo: { playerID: 7, alliance: {} },
        botConfig: { name: "test", plugins: {}, gameServer: "EmpireEx_1" },
        sent,
        sendXT: async (cmd, params) => { sent.push([cmd, JSON.parse(params)]) },
        waitForResult: (key, _timeout, filter = () => true) => new Promise(resolve => {
            const handler = (obj, result) => {
                if (!filter(Object(obj), Number(result)))
                    return
                xtHandler.removeListener(key, handler)
                resolve([Object(obj), Number(result)])
            }
            xtHandler.on(key, handler)
            pending.push(key)
        }),
        ...overrides,
    }
    return bot
}

/**
 * Requires a repo module in worker mode with the game connection replaced.
 * `bot` stands in for ggeBot.js; `items` maps item file names to contents
 * (the real ones are downloaded at boot and are not in the repo).
 * `parentPort` stands in for the host's end of the worker's message port.
 */
function loadModule(relPath, { bot = fakeBot(), items = {}, extra = {}, mainThread = false, parentPort = { postMessage() {}, on() {} } } = {}) {
    const originalLoad = Module._load
    Module._load = function (request, parent, isMain) {
        if (request === "node:worker_threads")
            return { isMainThread: mainThread, parentPort, workerData: bot.botConfig }
        if (/(^|\/)ggeBot(\.js)?$/.test(request))
            return bot
        const item = request.match(/\/items\/([^/]+)\.json$/)
        if (item)
            return items[item[1]] ?? []
        // The module under test is required by absolute path and must never be the stand-in.
        for (const [pattern, value] of Object.entries(extra))
            if (request.endsWith(pattern) && !path.isAbsolute(request))
                return value
        return originalLoad.call(this, request, parent, isMain)
    }
    try {
        for (const key of Object.keys(require.cache))
            if (key.startsWith(repo) && !key.includes("node_modules"))
                delete require.cache[key]
        return { mod: require(path.join(repo, relPath)), bot }
    } finally {
        Module._load = originalLoad
    }
}

/**
 * Hands a plugin new settings the way SetPluginOptions does while the bot runs (ggeBot.js applyPluginOptions): the set
 * is replaced whole, in the object botConfig.plugins holds, with no restart.
 */
function applyPluginOptions(stored, next) {
    for (const key of Object.keys(stored))
        if (!Object.hasOwn(next, key))
            delete stored[key]
    Object.assign(stored, next)
}

module.exports = { loadModule, fakeBot, applyPluginOptions, repo }
