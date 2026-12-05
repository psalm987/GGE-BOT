const { EVENT_PROFILES, eventCampOptions, eventCampChecks, eventCampTargets } = require("../../eventCamps.js")

if (require("node:worker_threads").isMainThread)
    return module.exports = { targets: eventCampTargets(EVENT_PROFILES.daimyo), pluginOptions: eventCampOptions(EVENT_PROFILES.daimyo), checks: eventCampChecks }

require("./sharedEventCampLogic.js")(EVENT_PROFILES.daimyo, __filename)
