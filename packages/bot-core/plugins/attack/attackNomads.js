const { EVENT_PROFILES, eventCampOptions, eventCampChecks, eventCampTargets } = require("../../eventCamps.js")

if (require("node:worker_threads").isMainThread)
    return module.exports = { targets: eventCampTargets(EVENT_PROFILES.nomad), pluginOptions: eventCampOptions(EVENT_PROFILES.nomad), checks: eventCampChecks }

require("./sharedEventCampLogic.js")(EVENT_PROFILES.nomad, __filename)
