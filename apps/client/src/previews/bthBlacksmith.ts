import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading } from "./fields.ts"

/** The BTH blacksmith's settings: the stock to keep of each item, where 0 leaves an item alone, and whether the Outers main castle follows them. */
export const bthBlacksmith: PluginCatalogEntry = {
    key: "bthBlacksmith",
    force: false,
    hidden: false,
    options: [
        heading("stockTitle"),
        count("skips", 0, 10_000, { value: 0, step: 20 }),
        count("feathers", 0, 10_000, { value: 0, step: 10 }),
        count("wood", 0, 1_000_000, { value: 0, step: 10_000 }),
        count("stone", 0, 1_000_000, { value: 0, step: 10_000 }),
        count("meleeAttackers", 0, 100_000, { value: 0, step: 100 }),
        count("rangedAttackers", 0, 100_000, { value: 0, step: 100 }),
        count("meleeDefenders", 0, 100_000, { value: 0, step: 100 }),
        count("rangedDefenders", 0, 100_000, { value: 0, step: 100 }),
        count("breachingTowers", 0, 10_000, { value: 0, step: 50 }),
        count("shieldWalls", 0, 10_000, { value: 0, step: 50 }),
        count("boulders", 0, 10_000, { value: 0, step: 50 }),
        check("outers"),
    ],
}
