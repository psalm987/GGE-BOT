import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading, skips } from "./fields.ts"

/** The Castle manager's settings: repairs, upgrades, ring levels, decorations, castle items and spare materials, for every castle but Storm Islands and Berimond. */
export const castleManager: PluginCatalogEntry = {
    key: "castleManager",
    force: false,
    hidden: false,
    options: [
        check("everyCastle", true),
        heading("repairsTitle"),
        check("repairFirst", true),
        check("repairWithHelp", true),
        heading("upgradesTitle"),
        check("upgradeWithRubies"),
        count("rubyLimitPerDay", 0, 1_000_000, { value: 0, step: 1000, unit: "rubies" }),
        check("expandWithResources", true),
        check("finishWithSkips", true),
        skips(),
        heading("ringsTitle"),
        count("wallLevel", 1, 9, { value: 9 }),
        count("gateLevel", 1, 9, { value: 9 }),
        count("towerLevel", 1, 9, { value: 9 }),
        count("moatLevel", 1, 4, { value: 4 }),
        heading("decorationsTitle"),
        check("storeDecorations"),
        check("keepCastleItems"),
        count("replaceItemBelow", 1, 1440, { value: 60, unit: "minutes" }),
        heading("materialsTitle"),
        check("moveMaterials"),
        count("moveAbove", 0, 100_000_000, { value: 100_000, step: 10_000 }),
    ],
}
