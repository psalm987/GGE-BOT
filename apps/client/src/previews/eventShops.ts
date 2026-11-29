import { check, count, pick, words, type Preview } from "./fields.ts"

/**
 * One shop's tab: a switch that starts off, when to buy, the packages to buy in order, a currency floor and a spend cap.
 * A village is always open and has no event, so it offers no rule tied to one and caps the spending by the day.
 */
function shop(key: string, kind: "event" | "village") {
    const own = (name: string) => ({ labelKey: `previews.eventShops.shop${name}` })
    const event = kind === "event"
    return {
        key,
        options: [
            check(`${key}On`, false, own("On")),
            pick(`${key}Rule`, event ? ["atStart", "beforeEnd", "currencyReaches", "weekly", "byHand"] : ["weekly", "currencyReaches"], 0, own("Rule")),
            ...event ? [count(`${key}MinutesBefore`, 1, 10_080, { value: 30, unit: "minutes", ...own("MinutesBefore") })] : [],
            count(`${key}CurrencyAt`, 0, 1_000_000_000, { step: 1000, ...own("CurrencyAt") }),
            pick(`${key}Day`, ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"], 0, own("Day")),
            count(`${key}Hour`, 0, 23, { value: 10, ...own("Hour") }),
            words(`${key}List`, own("List")),
            count(`${key}MostEach`, 1, 1000, { value: 1, ...own("MostEach") }),
            count(`${key}Floor`, 0, 1_000_000_000, { step: 1000, ...own("Floor") }),
            count(`${key}${event ? "Cap" : "DailyCap"}`, 0, 1_000_000_000, { step: 1000, ...own(event ? "Cap" : "DailyCap") }),
        ],
    }
}

const tabs = [
    shop("masterBlacksmith", "event"),
    shop("nomadKhan", "event"),
    shop("samurai", "event"),
    shop("villageSands", "village"),
    shop("villageGlacier", "village"),
    shop("villagePeaks", "village"),
]

/** The Blacksmith and event shops' settings, a tab for each shop. */
export const eventShops: Preview = {
    key: "eventShops",
    force: false,
    hidden: false,
    options: tabs.flatMap(tab => tab.options),
    tabs,
}
