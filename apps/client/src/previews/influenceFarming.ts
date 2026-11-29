import type { PluginCatalogEntry } from "@gge/contracts"
import { army, check, count, heading, pick } from "./fields.ts"

/** A part of Influence farming's settings: the army, farming players, the alliance capital strategy and the VIP commander limits. */
export const influenceFarming: PluginCatalogEntry = {
    key: "influenceFarming",
    force: false,
    hidden: false,
    options: [
        heading("armyTitle"),
        army(),
        count("minSoldiers", 1, 100_000, { value: 32, unit: "troops" }),
        heading("playersTitle"),
        check("farmPlayers"),
        count("minInfluence", 0, 1_000_000_000, { value: 0, step: 1000 }),
        count("maxMight", 0, 1_000_000_000_000, { step: 100_000 }),
        heading("capitalsTitle"),
        pick("capitalPlan", ["farmAllDay", "slowdownAtReset", "burstAfterReset"]),
        count("burstMinutes", 5, 1440, { value: 5, unit: "minutes" }),
        count("rubyFloor", 0, 100_000_000, { value: 50_000, step: 10_000, unit: "rubies", labelKey: "previews.shared.rubyFloor" }),
        count("dailyRubies", 0, 1_000_000, { value: 5000, step: 500, unit: "rubies" }),
        heading("vipTitle"),
        count("vipPerDay", 0, 300),
        check("buyVip"),
        count("vipRestHours", 0, 23, { value: 4, unit: "hours" }),
    ],
}
