const fs = require("node:fs")
const path = require("node:path")
const paths = require("./paths.js")
const { namesOf } = require("./itemNames.js")
const { loadRewardNames } = require("./khanRewards.js")
const currencies = paths.loadItem("currencies")
const constructionItems = paths.loadItem("constructionItems")
const buildings = paths.loadItem("buildings")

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
 * What the client's reward keys for plain amounts are (each CollectableItem's SERVER_KEY), with the text that names it.
 * They come before the currencies, whose JSONKeys are a list of their own.
 */
const AMOUNTS = { C1: ["currency", "cash"], C2: ["currency", "gold"], VP: ["other", "dialog_VipScreen_premiumPoints_v2"], VT: ["other", "dialog_VipScreen_vipTime"], XP: ["other", "xp"] }

/** The reward keys whose value is an id or a level, so it must never be read as an amount. */
const NUMBERED = { GID: "gem", GLID: "random gem, level", GE: "random equipment, rarity", RE: "random hero, rarity" }

function buildingName(id, lang) {
    const building = buildings.find(({ wodID }) => wodID == id)
    const name = building && (textOf(lang, `${building.name}_${building.type}_name`) ?? textOf(lang, `${building.name}_name`))
    return name ?? `building ${id}`
}

/** A relic's type and tier, which between them settle its slot, its wearer and its picture. */
function relicId({ EQ, GEM }) {
    const [kind, type, tier] = Array.isArray(GEM) ? ["relicGem", GEM[1], GEM[2]] : ["relic", EQ?.[12]?.[0], EQ?.[12]?.[1]]
    return `${kind}:${Number.isInteger(type) && Number.isInteger(tier) ? `${type}-${tier}` : "unknown"}`
}

/** One prize, `[key, ...values]`, as `{ id, kind, name, amount }`, with no amount when it names none. */
function readPrize([key, ...values], lang) {
    const [value] = values
    if (key == "RI")
        return { id: relicId(Object(value)), kind: "relic", name: relicName(Object(value), lang) }
    const [id, amount = 1] = values.flat()
    switch (key) {
        case "U":
            return { id: `unit:${id}`, kind: "unit", name: namesOf([id])[0], amount }
        case "CI":
            return { id: `buildItem:${id}`, kind: "buildItem", name: buildItemName(id, lang), amount }
        case "LB":
            return { id: `box:${id}`, kind: "box", name: loadRewardNames()(`box:${id}`), amount }
        case "D":
            return { id: `building:${id}`, kind: "building", name: buildingName(id, lang), amount }
        case "UE":
        case "EUE":
            return { id: `equipment:${id}`, kind: "equipment", name: textOf(lang, `equipment_unique_${id}`) ?? `equipment ${id}` }
    }
    if (NUMBERED[key])
        return { id: `other:${key}-${id}`, kind: "equipment", name: `${NUMBERED[key]} ${id}` }
    if (values.length == 1 && Number.isFinite(value)) {
        if (AMOUNTS[key])
            return { id: `amount:${key}`, kind: AMOUNTS[key][0], name: textOf(lang, AMOUNTS[key][1]) ?? key, amount: value }
        const currency = currencies.find(({ JSONKey }) => JSONKey == key)
        const name = currency && textOf(lang, `currency_name_${currency.assetName || currency.Name}`)
        return { id: `${currency ? "currency" : "other"}:${key}`, kind: currency ? "currency" : "other", name: name ?? key, amount: value }
    }
    const parts = [key, ...values.flat().filter(part => part !== null && typeof part != "object")]
    return { id: `other:${parts.join("-")}`.slice(0, 100), kind: "other", name: parts.join(" ").slice(0, 200) }
}

/**
 * A prize list such as a wheel's `R`, [[key, ...values], ...], as `[{ id, kind, name, amount }]` with the game's English
 * names. `id` is the same each time a prize is won, so wins of it add up. A key this doesn't know keeps its key and
 * numbers.
 */
function readPrizes(prizes) {
    const lang = englishTexts()
    return (Array.isArray(prizes) ? prizes : []).filter(Array.isArray).map(prize => {
        const read = readPrize(prize, lang)
        return { ...read, amount: Number.isInteger(read.amount) && read.amount >= 0 ? read.amount : 1 }
    })
}

/** Prizes from readPrizes as one line of the log. The amounts of prizes with the same name are added up. */
function prizeText(prizes) {
    const totals = new Map()
    for (const { name, amount } of prizes)
        totals.set(name, (totals.get(name) ?? 0) + amount)
    return [...totals].map(([name, amount]) => `${name} x${amount}`).join(", ")
}

module.exports = { readPrizes, prizeText }
