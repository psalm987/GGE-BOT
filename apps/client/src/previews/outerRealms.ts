import type { PluginCatalogEntry } from "@gge/contracts"
import { army, check, count, heading, pick, words } from "./fields.ts"

/** The Outer Realms' settings: the forts to attack, the army, what aquamarine buys, and food sent from the Great Empire main castle. */
export const outerRealms: PluginCatalogEntry = {
    key: "outerRealms",
    force: false,
    hidden: false,
    options: [
        heading("easyForts"),
        check("easy60", true, { labelKey: "previews.outerRealms.level60" }),
        check("easy70", true, { labelKey: "previews.outerRealms.level70" }),
        check("easy80", true, { labelKey: "previews.outerRealms.level80" }),
        heading("hardForts"),
        check("hard40", false, { labelKey: "previews.outerRealms.level40" }),
        check("hard50", false, { labelKey: "previews.outerRealms.level50" }),
        check("hard60", false, { labelKey: "previews.outerRealms.level60" }),
        check("hard70", true, { labelKey: "previews.outerRealms.level70" }),
        check("hard80", true, { labelKey: "previews.outerRealms.level80" }),
        army(),
        words("commanders", { labelKey: "previews.shared.commanders" }),
        heading("aquamarineTitle"),
        check("buyCoins"),
        check("buyXP"),
        check("buySkips5h"),
        check("buySkips24h"),
        pick("decoration", ["Off", "Crab Rock", "Tide Garden", "Whale Lagoon"]),
        heading("foodTitle"),
        check("sendFood"),
        count("sendBelow", 0, 100_000_000, { value: 100_000, step: 10_000 }),
        count("keepInSource", 0, 100_000_000, { value: 50_000, step: 10_000 }),
    ],
}
