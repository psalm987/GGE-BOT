import type { PluginCatalogEntry } from "@gge/contracts"
import { army, check, count, pick, skips, words } from "./fields.ts"

/** The Leveller's settings: the towers to attack in order, the level to reach, and how the attacks are sent. */
export const leveller: PluginCatalogEntry = {
    key: "leveller",
    force: false,
    hidden: false,
    options: [
        words("towers"),
        pick("kingdomChoice", ["greatEmpire", "burningSands", "everwinterGlacier", "firePeaks", "stormIslands"]),
        { type: "CastlePicker", key: "sourceCastle", default: null },
        army(),
        pick("horseKind", ["feather", "coin"], 0, { labelKey: "previews.shared.horse" }),
        count("targetLevel", 2, 81, { value: 70 }),
        skips(),
        words("commanders"),
        check("stopOnRefusals", true),
    ],
}
