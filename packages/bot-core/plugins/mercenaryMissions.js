if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: [] }

const { events } = require("../ggeBot.js")
const err = require("../err.json")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")

const MINUTE = 60_000
/** A mission's `S`, from the client's CastleMercenaryData. */
const OPEN = 0, RUNNING = 1, DONE = 2
/** The request that only reads the list. The same request with a mission's id starts an open mission, for its price, or claims a finished one. */
const READ = -1
const MAX_BACKOFF = 6 * 60 * MINUTE

const secondsLeft = mission => Number(mission.RD) || 0
const isDone = mission => mission.S === DONE || mission.S === RUNNING && secondsLeft(mission) <= 0
const isRunning = mission => mission.S === RUNNING && secondsLeft(mission) > 0
/** Only the free kind with no price: a mission whose price the bot can't read is never started. */
const isFree = mission => mission.S === OPEN && mission.Q === 0 && mission.P === 0

let failures = 0
/** The post's `{ missions, newIn }` after the request, or undefined when the game refused it or said nothing. */
async function post(MID) {
    const { reply, result } = await ask("mpe", { MID })
    if (result === 0 && Array.isArray(reply.M)) {
        failures = 0
        return { missions: reply.M, newIn: Number(reply.NM) || 0 }
    }
    console.warn("mercenaryRefused", result === undefined ? "TIMED_OUT" : err[result] ?? result)
}
const backOff = () => Math.min(MAX_BACKOFF, 20 * MINUTE * 2 ** failures++) + boxMullerRandom(MINUTE, 5 * MINUTE)

async function cycle(active) {
    let list = await post(READ)
    if (!list)
        return backOff()
    for (const mission of list.missions.filter(isDone)) {
        await pause(2000, 6000)
        if (!active())
            return
        list = await post(mission.ID)
        if (!list)
            return backOff()
        console.log("mercenaryClaimed")
    }

    const free = list.missions.find(isFree)
    if (free && !list.missions.some(isRunning)) {
        await pause(2000, 6000)
        if (!active())
            return
        list = await post(free.ID)
        if (!list)
            return backOff()
        console.log("mercenaryStarted")
    }
    const running = list.missions.find(isRunning)
    return Math.max(MINUTE, (running ? secondsLeft(running) : list.newIn) * 1000) + boxMullerRandom(MINUTE, 6 * MINUTE)
}

events.once("load", () => chore("mercenaryMissions", cycle, boxMullerRandom(3 * MINUTE, 12 * MINUTE)))
