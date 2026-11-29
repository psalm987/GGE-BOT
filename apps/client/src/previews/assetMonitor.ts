import type { PluginCatalogEntry } from "@gge/contracts"

/** What the Asset Monitor's settings will be: watch the player's capitals and metropolises, and clear a captured one with an attack. */
export const assetMonitor: PluginCatalogEntry = {
    key: "assetMonitor",
    force: false,
    hidden: false,
    breaksPeace: true,
    options: [
        { type: "Checkbox", key: "dryRun", default: true },
        { type: "Checkbox", key: "protect", default: true },
        { type: "Number", key: "checkInterval", min: 1, max: 60, default: 5, unit: "minutes" },
        { type: "Number", key: "maxPerDay", min: 1, max: 4000, default: 50, unit: "attacks" },
        { type: "CastlePicker", key: "sourceCastle", default: null },
        { type: "ArmyMode", key: "armyMode", default: "autofill", autofill: { sides: { left: true, front: true, right: true }, waves: "all", tools: [] } },
    ],
}
