const { optionDefs } = require("../eventShopPlan.js")

if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: optionDefs() }

require("../eventShops.js").start(__filename, "blacksmith")
