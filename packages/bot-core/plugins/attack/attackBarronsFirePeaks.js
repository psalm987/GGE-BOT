if (require("node:worker_threads").isMainThread) {
    const { baronOptions, baronChecks } = require("./sharedBarronAttackLogic.js")
    return module.exports = { targets: [{ kingdom: 3, areaType: require("../../areaTypes.js").AreaType.barron }], pluginOptions: baronOptions({ kingdom: 3 }), checks: baronChecks }
}

const { KingdomID, AreaType } = require("../../protocols.js")
const { events } = require("../../ggeBot.js")
const commonAttack = require("./sharedBarronAttackLogic.js")

events.on("load", () => commonAttack(AreaType.barron, KingdomID.firePeaks, 71, __filename))
