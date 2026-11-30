import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading } from "./fields.ts"

/** The Equipment manager's settings: which commanders to build, which gear to sell, what to protect, and how often to look. */
export const equipmentManager: PluginCatalogEntry = {
    key: "equipmentManager",
    force: false,
    hidden: false,
    options: [
        heading("buildTitle"),
        check("buildSpeed"),
        check("buildCoinCost"),
        heading("sellTitle"),
        check("sellCommon", true),
        check("sellRare", true),
        check("sellEpic", true),
        check("sellLegendary"),
        heading("slotsTitle"),
        check("slotArmor", true),
        check("slotWeapon", true),
        check("slotHelmet", true),
        check("slotArtifact", true),
        check("slotHero", true),
        heading("protectTitle"),
        check("protectEnchanted", true),
        check("protectGemmed", true),
        count("checkEvery", 60, 3600, { value: 300, step: 30, unit: "seconds" }),
    ],
}
