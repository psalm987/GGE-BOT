const fs = require("node:fs")
const path = require("node:path")
const paths = require("./paths.js")
const { namesOf } = require("./itemNames.js")
const { loadRewardNames } = require("./khanRewards.js")
const currencies = paths.loadItem("currencies")
const constructionItems = paths.loadItem("constructionItems")

/** The words for a slot in the client's `relicequip_dialog_category_relic<Slot>` texts, by slotID. */
const RELIC_SLOTS = { 1: "Armor", 2: "Weapon", 3: "Helmet", 4: "Artifact", 6: "Hero" }

/** The slot in a build item's text id, `ci_<slot>_<name>`, by slotTypeID. */
const BUILD_ITEM_SLOTS = ["appearance", "primary", "secondary"]

/** The game's English texts, or none when the game data isn't there. */
function englishTexts() {
    try {
        return JSON.parse(fs.readFileSync(path.join(paths.lang, "en.json"), "utf8"))
    } catch {
        return {}
    }
}

/**
 * A relic as the client names it (RelicEquipmentVO.nameString), with its kind: "Divine courage (Relic weapon)".
 * `EQ` is an equipment array, [id, slot, wearer, ..., [relicType, tier, might, gem]].
 */
function relicName({ EQ, GEM }, lang) {
    if (Array.isArray(GEM))
        return lang.relicequip_dialog_category_relicGem ?? "Relic gem"
    const slot = EQ?.[1]
    const kind = lang[`relicequip_dialog_category_relic${RELIC_SLOTS[slot]}`] ?? "Relic"
    const name = lang[`relicequip_tier${EQ?.[12]?.[1]}_slot${slot}_name`]
    return name ? `${name} (${kind})` : kind
}

/** The text under `id`, whatever its case: the client's texts ignore case. */
const textOf = (lang, id) => lang[id] ?? Object.entries(lang).find(([key]) => key.toLowerCase() == id.toLowerCase())?.[1]

function buildItemName(id, lang) {
    const item = constructionItems.find(({ constructionItemID }) => constructionItemID == id)
    const name = item && textOf(lang, `ci_${BUILD_ITEM_SLOTS[item.slotTypeID ?? 0]}_${item.name}`)
    return name ? `${name} (level ${item.level})` : `construction item ${id}`
}

/**
 * One prize, `[key, ...values]`, as `{ name, amount }`, by the client's reward keys (each CollectableItem's SERVER_KEY) or a
 * currency's JSONKey. A shape this doesn't know keeps its key and numbers as the name.
 */
function readPrize([key, ...values], lang) {
    const [value] = values
    if (key == "RI")
        return { name: relicName(Object(value), lang), amount: 1 }
    const [id, amount] = values.flat()
    if (key == "U")
        return { name: namesOf([id])[0], amount }
    if (key == "CI")
        return { name: buildItemName(id, lang), amount }
    if (key == "LB")
        return { name: loadRewardNames()(`box:${id}`), amount }
    if (key == "UE")
        return { name: textOf(lang, `equipment_unique_${id}`) ?? `equipment ${id}`, amount: 1 }
    if (values.length == 1 && Number.isFinite(value)) {
        const currency = currencies.find(({ JSONKey }) => JSONKey == key)
        return { name: (currency && textOf(lang, `currency_name_${currency.assetName || currency.Name}`)) ?? key, amount: value }
    }
    return { name: [key, ...values.flat().filter(part => part !== null && typeof part != "object")].join(" "), amount: 1 }
}

/**
 * Prizes, [[key, ...values], ...] as a wheel's `R` lists them, as one text in the game's English names. The amounts of
 * prizes with the same name are added up.
 */
function prizeText(prizes) {
    const lang = englishTexts()
    const totals = new Map()
    for (const prize of prizes.filter(Array.isArray)) {
        const { name, amount } = readPrize(prize, lang)
        totals.set(name, (totals.get(name) ?? 0) + (Number.isFinite(amount) ? amount : 1))
    }
    return [...totals].map(([name, amount]) => `${name} x${amount}`).join(", ")
}

module.exports = { prizeText }
