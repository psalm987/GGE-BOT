const { parentPort } = require("node:worker_threads")
const { events } = require("./ggeBot.js")
const ActionType = require("./actions.json")
require("./protocols.js")

/** Events listed within this long of the login were running when it finished, or began while it was under way. */
const LOGIN_WINDOW_MS = 30 * 1000

let loadedAt = Infinity
events.on("load", () => { loadedAt = Date.now() })

events.on("eventStart", eventInfo => {
    const eventId = Number(eventInfo?.EID)
    const secondsLeft = Number(eventInfo?.RS)
    if (!Number.isInteger(eventId) || !(secondsLeft > 0))
        return
    const now = Date.now()
    parentPort.postMessage([ActionType.EventStarted, { eventId, endsAt: Math.round(now + secondsLeft * 1000), atLogin: now - loadedAt < LOGIN_WINDOW_MS }])
})
