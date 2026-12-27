/** The timer of a kingdom's goods transfer, and the time skips that shorten it (`msk`, docs/protocol/storm-transfer.md). */
const { ClientCommands, KingdomSkipType } = require("./protocols.js")
const { spendSkip, skipRefused, MinuteSkipType } = require("./plugins/skips.js")
const { pause } = require("./pacing.js")

/**
 * When each transfer timer was read. The game's RS is the seconds left at that moment and is never updated in
 * between, so a timer read an hour ago has an hour less left.
 */
const timerReadAt = new WeakMap()
function secondsLeft(transfer) {
    if (!(transfer?.remainingTime > 0))
        return 0
    if (!timerReadAt.has(transfer))
        timerReadAt.set(transfer, transfer.seenAt ?? Date.now())
    return Math.max(0, transfer.remainingTime - (Date.now() - timerReadAt.get(transfer)) / 1000)
}

/**
 * Skips the goods transfer on its way to `castle` until at most `landWithin` seconds are left, waiting a few seconds
 * after each skip that went through, as a player clicks them. An msk reply with the kingdom info replaces the timer;
 * one without it leaves the old timer, so the skip is counted down on it here, or the next look would skip the same
 * time again. `skipTypes` is the calling plugin's stored option, if it has one.
 */
async function skipTransfer(castle, { landWithin = 0, skipTypes } = {}) {
    let used = false
    while (secondsLeft(castle.resourceTransfer) > landWithin) {
        const before = castle.resourceTransfer
        const skip = spendSkip(secondsLeft(before) - landWithin, skipTypes)
        if (skip == undefined)
            return
        if (used)
            await pause(1000, 3000)

        const result = await ClientCommands.skipResourceTransfer(skip, castle.kingdomID, KingdomSkipType.sendResource)
        if (result != 0) {
            if (skipRefused(skip, result))
                continue
            return
        }
        used = true
        if (castle.resourceTransfer === before)
            before.remainingTime -= MinuteSkipType[skip] * 60
    }
}

module.exports = { secondsLeft, skipTransfer }
