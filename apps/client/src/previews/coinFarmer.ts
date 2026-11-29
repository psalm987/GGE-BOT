import type { PluginCatalogEntry } from "@gge/contracts"
import { army, check, count, heading, pick, skips, words } from "./fields.ts"

/** The Coin farmer's settings: the tower it hits again and again, the army and horse, the goal and ruby floor, and the Outers extras. */
export const coinFarmer: PluginCatalogEntry = {
    key: "coinFarmer",
    force: false,
    hidden: false,
    options: [
        words("tower", { labelKey: "previews.shared.tower" }),
        words("commanders", { labelKey: "previews.shared.commanders" }),
        army(),
        pick("horseKind", ["feather", "coin"], 0, { labelKey: "previews.shared.horse" }),
        skips(),
        count("goalPercent", 0, 1000, { value: 0, step: 20, unit: "percent" }),
        check("buyMarauder"),
        check("buyReturnMaps"),
        count("rubyFloor", 0, 100_000_000, { value: 50_000, step: 10_000, unit: "rubies", labelKey: "previews.shared.rubyFloor" }),
        heading("outersTitle"),
        check("outers"),
        check("buyTroops"),
        count("keepCoins", 0, 2_000_000_000, { value: 0, step: 100_000, unit: "coins" }),
    ],
}
