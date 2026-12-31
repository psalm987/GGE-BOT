if (require('node:worker_threads').isMainThread)
    return module.exports = {}

const { events, sendXT, waitForResult } = require('../ggeBot')
const { paced } = require('./pacedActions.js')
const gems = require("../items/gems.json")
const sellGems = async e => {
    let gemsSold = 0
    for (const [id, amount] of Array.from(e.GEM)) {
        const gem = gems.find(e => e.gemID == id)
        if (!gem || gem.setID != undefined)
            continue

        for (let i = 0; i < amount; i++) {
            await paced(() => sendXT("sge", JSON.stringify({GID:gem.gemID,RGEM:0,LFID:-1})))
            gemsSold++
        }
    }

    console.log(gemsSold, 'gemsSold')
}
const equipmentType = {
    unique : 0,
    common : 1,
    rare : 2,
    epic : 3,
    legendary : 4,
    relic : 5,
    heroUnique : 10, 
    heroCommon : 11,
    heroRare : 12,
    heroEpic : 13,
    heroLegendary : 14,
    heroRelic : 15
}
class Equipment {
    constructor(e) {
        this.id = e[0]
        this.slotType = e[1]
        this.lordType = e[2]
        this.rarity = e[3]
        this.name = e[4]
        this.objectID = e[6]
        this.setID = e[7]
        this.enchantmentLevel = e[8]
        this.timeLeft = e[9] + Date.now() //TODO Verify
        this.temporary = e[9] > 0
        this.gemID = e[10]
    }
}

const sellEquipment = async e => {
    let equipmentSold = 0
    for (const equipment of Array.from(e.I).map(e => new Equipment(e))) {
        if([equipmentType.relic, equipmentType.heroRelic, equipmentType.unique, equipmentType.heroUnique]
            .includes(equipment.rarity))
            continue
        if(equipment.setID != -1)
            continue

        await paced(() => sendXT("seq", JSON.stringify({EID:equipment.id, LID:-1, EX:0, LFID:-1})))
        equipmentSold++
    }
    console.log("equipmentSold", equipmentSold)
}

let selling = false
const sellEverything = async () => {
    if (selling)
        return

    selling = true
    try {
        for (const [list, sell] of [["ggm", sellGems], ["gei", sellEquipment]]) {
            await sendXT(list, JSON.stringify({}))
            const [inventory, result] = await waitForResult(list, 1000 * 10)
            if (result == 0)
                await sell(inventory)
        }
    }
    catch (e) {
        console.warn(e)
    }
    finally {
        selling = false
    }
}

events.on("load", () => {
    sellEverything()
    setInterval(sellEverything, 1000 * 60 * 5)
})
