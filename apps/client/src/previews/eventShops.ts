import { check, count, pick, words, type Preview } from "./fields.ts"

/** One event shop's tab: a switch that starts off, when to buy, the packages to buy in order, a currency floor and a spend cap per event. */
function shop(key: string) {
    const own = (name: string) => ({ labelKey: `previews.eventShops.shop${name}` })
    return {
        key,
        options: [
            check(`${key}On`, false, own("On")),
            pick(`${key}Rule`, ["atStart", "beforeEnd", "currencyReaches", "weekly", "byHand"], 0, own("Rule")),
            count(`${key}MinutesBefore`, 1, 10_080, { value: 30, unit: "minutes", ...own("MinutesBefore") }),
            count(`${key}CurrencyAt`, 0, 1_000_000_000, { step: 1000, ...own("CurrencyAt") }),
            pick(`${key}Day`, ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"], 0, own("Day")),
            count(`${key}Hour`, 0, 23, { value: 10, ...own("Hour") }),
            words(`${key}List`, own("List")),
            count(`${key}MostEach`, 1, 1000, { value: 1, ...own("MostEach") }),
            count(`${key}Floor`, 0, 1_000_000_000, { step: 1000, ...own("Floor") }),
            count(`${key}Cap`, 0, 1_000_000_000, { step: 1000, ...own("Cap") }),
        ],
    }
}

const tabs = ["masterBlacksmith", "nomadKhan", "samurai"].map(shop)

/** The Blacksmith and event shops' settings, a tab for each shop. Village shops belong to the Native village module. */
export const eventShops: Preview = {
    key: "eventShops",
    force: false,
    hidden: false,
    options: tabs.flatMap(tab => tab.options),
    tabs,
}
