import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading, kingdomChecks } from "./fields.ts"

/** The MP builder's settings: the kingdoms to build in, dwellings, relic levels for four buildings, outposts and the ruby limits. */
export const mpBuilder: PluginCatalogEntry = {
    key: "mpBuilder",
    force: false,
    hidden: false,
    options: [
        heading("kingdomsTitle"),
        ...kingdomChecks("kingdom"),
        heading("dwellingsTitle"),
        check("dwellings"),
        count("dwellingLevel", 1, 12, { value: 12 }),
        heading("relicsTitle"),
        heading("farmhouse"),
        count("farmhouseFrom", 1, 20, { value: 1, labelKey: "previews.mpBuilder.relicFrom" }),
        count("farmhouseTo", 0, 20, { value: 0, labelKey: "previews.mpBuilder.relicTo" }),
        heading("greenhouse"),
        count("greenhouseFrom", 1, 20, { value: 1, labelKey: "previews.mpBuilder.relicFrom" }),
        count("greenhouseTo", 0, 20, { value: 0, labelKey: "previews.mpBuilder.relicTo" }),
        heading("woodcutter"),
        count("woodcutterFrom", 1, 20, { value: 1, labelKey: "previews.mpBuilder.relicFrom" }),
        count("woodcutterTo", 0, 20, { value: 0, labelKey: "previews.mpBuilder.relicTo" }),
        heading("quarry"),
        count("quarryFrom", 1, 20, { value: 1, labelKey: "previews.mpBuilder.relicFrom" }),
        count("quarryTo", 0, 20, { value: 0, labelKey: "previews.mpBuilder.relicTo" }),
        check("includeOutposts", true),
        heading("rubiesTitle"),
        count("dailyRubies", 0, 1_000_000, { value: 5000, step: 500, unit: "rubies" }),
        count("keepRubies", 0, 100_000_000, { value: 50_000, step: 1000, unit: "rubies", labelKey: "previews.shared.rubyFloor" }),
    ],
}
