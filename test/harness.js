// Loads the real bot files with the network, game data and worker thread stubbed.
const Module = require("node:module")
const EventEmitter = require("node:events")
const path = require("node:path")

const root = path.join(__dirname, "..")
const original = Module._load

class FakeSocket extends EventEmitter {
    sent = []
    closed = false
    send(message) { this.sent.push(message) }
    pause() { }
    close() { this.closed = true; this.onclose?.() }
}

function load({ fakeGgeBot = true, plugins = {}, stubs = {} } = {}) {
    const posted = []
    const parentPort = Object.assign(new EventEmitter(), { postMessage: message => posted.push(message) })
    const botConfig = { name: "test", gameServer: "zone", gameURL: "url", plugins, internalWorker: true }
    const xtHandler = new EventEmitter()
    const sent = []
    let socket

    const answerRefresh = cmd => cmd == "dcl" && setTimeout(() => xtHandler.emit("dcl", { C: [] }, 0))
    const ggeBot = {
        botConfig, xtHandler, events: new EventEmitter(), status: {},
        playerInfo: { playerID: 1, level: 70 },
        sendXT: async (cmd, json) => { sent.push({ cmd, body: JSON.parse(json), at: Date.now() }); (ggeBot.onSend ?? answerRefresh)(cmd, JSON.parse(json)) },
        waitForResult: (key, _timeout, predicate = () => true) => new Promise(resolve => {
            xtHandler.on(key, function self(obj, result) {
                if (!predicate(Object(obj), result)) return
                xtHandler.off(key, self)
                resolve([Object(obj), result])
            })
        })
    }

    Module._load = function (request, parent, isMain) {
        const name = path.basename(request, ".js")
        if (stubs[name]) return stubs[name]
        if (request === "node:worker_threads") return { isMainThread: false, parentPort, workerData: botConfig }
        if (request === "ws") return function () { return socket = new FakeSocket() }
        if (request.endsWith("ggeConfig.json")) return { timeoutMultiplier: 1 }
        if (request.includes("/items/")) return []
        if (request.includes("plugins-extra")) throw new Error("not installed")
        if (fakeGgeBot && name === "ggeBot") return ggeBot
        return original.call(this, request, parent, isMain)
    }
    for (const file of Object.keys(require.cache))
        if (file.startsWith(root) && !file.includes("node_modules") && !file.includes(`${path.sep}test${path.sep}`))
            delete require.cache[file]

    return {
        ggeBot, xtHandler, sent, posted,
        get socket() { return socket },
        require: file => require(path.join(root, file))
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

module.exports = { load, sleep }
