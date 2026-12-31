if (require('node:worker_threads').isMainThread) {
    module.exports = {
        pluginOptions: [
            {
                type: "Text",
                key: "feastFoodReduction",
                default: "150000"
            },
            {
                type: "Text",
                key: "minimumFood",
                default: "150000"
            },
            {
                type: "Text",
                key: "minimumFoodRate",
                default: "0"
            },
        ]
    }
    return
}

const { ClientCommands, KingdomID, AreaType, castles, refreshCastles } = require("../protocols.js")
const { paced } = require("./pacedActions.js")
const { events, botConfig } = require("../ggeBot.js")
const pluginOptions = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}
const feastFoodReduction = pluginOptions.feastFoodReduction ? Number(pluginOptions.feastFoodReduction): 150000
const minimumFood = pluginOptions.minimumFood ? Number(pluginOptions.minimumFood): 150000
const minimumFoodRate = pluginOptions.minimumFoodRate ? Number(pluginOptions.minimumFoodRate) : 0

const maxFoodAge = 60 * 1000

const canFeast = castle => {
    if ([KingdomID.stormIslands, KingdomID.berimond].includes(castle.kingdomID))
        return false

    const production = castle.getProductionData
    const foodRate = production.deltaFood - production.FoodConsumptionRate * production.foodConsumptionReductionPercentage
    if (foodRate < Math.max(0, minimumFoodRate))
        return false

    return !(castle.kingdomID == KingdomID.greatEmpire && castle.areaInfo.type == AreaType.mainCastle &&
        production.maxAmountFood < castle.food)
}

let feasting = false
const tryToFeast = async () => {
    if (feasting)
        return

    feasting = true
    let feasts = 0
    try {
        await refreshCastles(maxFoodAge)

        for (const castle of castles.filter(canFeast)) {
            while (minimumFood < (castle.food - feastFoodReduction) && feastFoodReduction <= castle.food) {
                const { result } = await paced(() => ClientCommands.startFeast(8, castle.id, castle.kingdomID))
                if (result != 0)
                    break

                feasts++
                castle.food -= feastFoodReduction
            }
        }
    }
    catch (e) {
        console.warn(e)
    }
    finally {
        feasting = false
    }

    if (feasts > 0)
        console.log("consumed", feastFoodReduction * feasts)
    else
        console.log("notEnoughFoodToFeast")
}

events.once("load", () => {
    setInterval(tryToFeast, 1000 * 60 * 8)
    tryToFeast()
})
