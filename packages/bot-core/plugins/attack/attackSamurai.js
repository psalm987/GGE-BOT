const { EVENT_PROFILES, eventCampOptions, eventCampChecks, eventCampTargets } = require("../../eventCamps.js")

if (require("node:worker_threads").isMainThread)
    return module.exports = { targets: eventCampTargets(EVENT_PROFILES.samurai), pluginOptions: eventCampOptions(EVENT_PROFILES.samurai), checks: eventCampChecks }

require("./sharedEventCampLogic.js")(EVENT_PROFILES.samurai, __filename)
