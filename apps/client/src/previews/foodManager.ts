import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading, kingdomChecks, skips } from "./fields.ts"

/** The Food manager's settings: when a castle counts as running out, how much a donor keeps, and what it may spend on the trip. */
export const foodManager: PluginCatalogEntry = {
    key: "foodManager",
    force: false,
    hidden: false,
    options: [
        heading("sendTitle"),
        count("runningOutHours", 0.5, 48, { value: 6, step: 0.5, unit: "hours" }),
        count("donorKeeps", 0, 10_000_000, { value: 100_000, step: 10_000 }),
        count("smallestSend", 1000, 1_000_000, { value: 5000, step: 1000 }),
        check("fillReceiver", true),
        check("tripWithSkips", true),
        skips(),
        heading("kingdomsTitle"),
        ...kingdomChecks("kingdom"),
    ],
}
