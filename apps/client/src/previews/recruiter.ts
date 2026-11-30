import type { PluginCatalogEntry } from "@gge/contracts"
import { heading, pick } from "./fields.ts"

/** The Recruiter's settings: the coin troop to recruit in each kind of event castle. Until the troop list is built, each starts on None. */
export const recruiter: PluginCatalogEntry = {
    key: "recruiter",
    force: false,
    hidden: false,
    options: [
        heading("troopsTitle"),
        pick("mainCastle", ["None"]),
        pick("allianceCapital", ["None"]),
        pick("outpost", ["None"]),
        pick("kingdomCastle", ["None"]),
        pick("cityState", ["None"]),
        pick("factionCamp", ["None"]),
    ],
}
