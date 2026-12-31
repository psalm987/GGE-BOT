if (require('node:worker_threads').isMainThread)
    return module.exports = { hidden: true }

const { sendXT, waitForResult } = require("../../ggeBot.js")
const difficulties = require("../../items/eventAutoScalingDifficulties.json")
const ggeConfig = require("../../ggeConfig.json")

const notChosen = -1
const choices = new WeakMap()

async function choose(eventID, difficultyTypeID) {
    if (ggeConfig.classicBug && difficultyTypeID == 0)
        return notChosen

    const difficultyID = Number(difficulties.find(e =>
        e.difficultyTypeID == difficultyTypeID && e.eventID == eventID).difficultyID)

    await sendXT("sede", JSON.stringify({ EID: eventID, EDID: difficultyID, C2U: 0 }))
    await waitForResult("sede", 1000 * 10)
    return difficultyID
}

/**
 * An event has one difficulty, so when plugins share an event the first one to ask decides.
 * @returns {Promise<Number>} the difficulty in effect
 */
async function selectDifficulty(eventInfo, difficultyTypeID) {
    if (eventInfo.EDID != notChosen)
        return eventInfo.EDID

    const existing = choices.get(eventInfo)
    if (existing) {
        if (existing.difficultyTypeID != difficultyTypeID)
            console.warn("Event difficulty was already chosen by another plugin")
        return existing.result
    }

    const result = choose(eventInfo.EID, difficultyTypeID)
    choices.set(eventInfo, { difficultyTypeID, result })
    return result
}

module.exports = { selectDifficulty }
