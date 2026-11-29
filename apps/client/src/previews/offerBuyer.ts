import type { PluginCatalogEntry } from "@gge/contracts"
import { check, count, heading, words } from "./fields.ts"

/** The Offer buyer's settings: watch the shop, say which offers to buy, and the ruby limits that come with buying. */
export const offerBuyer: PluginCatalogEntry = {
    key: "offerBuyer",
    force: false,
    hidden: false,
    options: [
        heading("watchTitle"),
        check("watchShop", true),
        check("tellDiscord", true),
        heading("buyTitle"),
        words("offerRule"),
        check("buyMatching"),
        check("neverBuyTwice", true),
        count("keepRubies", 0, 100_000_000, { value: 50_000, step: 10_000, unit: "rubies", labelKey: "previews.shared.rubyFloor" }),
        count("spendPerDay", 0, 100_000_000, { value: 10_000, step: 1000, unit: "rubies" }),
    ],
}
