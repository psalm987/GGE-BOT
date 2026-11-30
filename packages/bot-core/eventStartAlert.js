const { parentPort } = require("node:worker_threads")
const { events } = require("./ggeBot.js")
const ActionType = require("./actions.json")
require("./protocols.js")

events.on("eventStart", (eventInfo, { atLogin = false } = {}) => {
    const eventId = Number(eventInfo?.EID)
    const secondsLeft = Number(eventInfo?.RS)
    if (!Number.isInteger(eventId) || !(secondsLeft > 0))
        return
    parentPort.postMessage([ActionType.EventStarted, { eventId, endsAt: Math.round(Date.now() + secondsLeft * 1000), atLogin }])
})
