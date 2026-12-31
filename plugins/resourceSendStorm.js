if (require('node:worker_threads').isMainThread)
    return module.exports = { hidden: true }

const { events, botConfig } = require("../ggeBot.js")
const { paced } = require("./pacedActions.js")

const {
    ClientCommands,
    KingdomID,
    AreaType,
    castles,
    unlockInfoList,
    refreshCastles
} = require("../protocols.js")

const maxStockAge = 60 * 1000
const reserve = Number(botConfig.plugins.attackStormForts?.resourceSendReserve ?? 0)

const isDestination = castle =>
    ![KingdomID.berimond, KingdomID.stormIslands].includes(castle.kingdomID) &&
    [AreaType.mainCastle, AreaType.externalKingdom].includes(castle.areaInfo.type) &&
    !(castle.resourceTransfer?.remainingTime > 0)

const sendable = (room, stock) => Math.max(0, Math.floor(Math.min(room, stock - reserve)))

async function sendTo(castle, stormCastle) {
    const production = castle.getProductionData
    const wood = sendable(production.maxAmountWood - castle.wood, stormCastle.wood)
    const stone = sendable(production.maxAmountStone - castle.stone, stormCastle.stone)
    const goods = [["W", wood], ["S", stone]].filter(([, amount]) => amount > 0)

    if (goods.length == 0)
        return

    const result = await paced(() =>
        ClientCommands.kingdomUnitTransfer(stormCastle.id, KingdomID.stormIslands, castle.kingdomID, goods))
    if (result != 0)
        return

    stormCastle.wood -= wood
    stormCastle.stone -= stone
    stormCastle.emit("resourceUpdate")
    console.log("sentResSend", JSON.stringify(goods), "toResSend", KingdomID[castle.kingdomID])
}

let sending = false
async function sendStormResources() {
    if (!unlockInfoList.find(e => e.kingdomID == KingdomID.stormIslands)?.isUnlocked)
        return console.warn("wontRunWithoutStormUnlocked")

    if (!(reserve >= 0))
        return console.warn("resourceSendReserve must be a plain number, nothing was sent")

    if (sending)
        return

    sending = true
    try {
        await refreshCastles(maxStockAge)

        const stormCastle = castles.find(e => e.kingdomID == KingdomID.stormIslands)
        for (const castle of stormCastle ? castles.filter(isDestination) : []) {
            try {
                await sendTo(castle, stormCastle)
            }
            catch (e) {
                console.warn(e)
            }
        }
    }
    finally {
        sending = false
    }
}

events.once("load", () => {
    sendStormResources()
    setInterval(sendStormResources, 1000 * 60 * 30)
})

module.exports = { sendStormResources }
