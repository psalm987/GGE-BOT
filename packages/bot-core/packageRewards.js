/**
 * What a shop package gives, and the name and picture the game's shop window shows for it, read the way the client
 * builds a package's reward list. Pure: the caller hands in the game's item tables. The client facts and their bundle
 * offsets are in docs/protocol/kings-market.md, under "How a card names and pictures a package".
 */

const SLOT_NAMES = ["appearance", "primary", "secondary"]
const BAG_SIZES = ["small", "medium", "large", "huge"]
const BAG_RARENESSES = ["common", "rare", "epic", "legendary"]
const HERO_SLOT = "6"
const UNIQUE = "0"
const UNIQUE_HERO = "10"

const byKey = (rows, key) => new Map((rows ?? []).map(row => [String(row[key]), row]))

/** The tables `rewardsOf` reads, indexed. `items` holds the game's tables by their names in the items file. */
function gameTables(items) {
    return {
        packages: byKey(items.packages, "packageID"),
        units: byKey(items.units, "wodID"),
        currencies: byKey(items.currencies, "Name"),
        currencyIds: byKey(items.currencies, "currencyID"),
        buildings: byKey(items.buildings, "wodID"),
        constructionItems: byKey(items.constructionItems, "constructionItemID"),
        equipments: byKey(items.equipments, "equipmentID"),
        lootBoxes: byKey(items.lootBoxes, "lootBoxID"),
        rewardBags: byKey(items.rewardBags, "bagID"),
        relicBluePrints: byKey(items.relicBluePrints, "id"),
        relicTypes: byKey(items.relicTypes, "id"),
    }
}

const ids = value => String(value ?? "").split(",").map(id => id.trim()).filter(Boolean)
const firstOf = (value, separator) => String(value ?? "").split(separator)

/**
 * A reward a field of `pack` names under the client's empty prefix, where the field is the reward's own key, or
 * undefined. A key the tables can't resolve still counts, as `other`, since the client still lists the reward.
 */
function keyedReward(key, value, tables) {
    switch (key) {
        case "equipmentIDs":
        case "enchantedEquipmentIDs":
            return ids(value).map(id => ({ type: "equipment", equipment: tables.equipments.get(id) }))
        case "relicEquipments": {
            const blueprint = tables.relicBluePrints.get(firstOf(value, "@")[0])
            return [{ type: "relic", relicType: blueprint && tables.relicTypes.get(String(blueprint.relicTypeID)) }]
        }
        case "lootBox": {
            const [id, amount] = firstOf(value, "+")
            return [{ type: "lootBox", lootBox: tables.lootBoxes.get(id), amount: Number(amount) || 1 }]
        }
        case "rewardBags": {
            const [id, amount] = firstOf(value, "+")
            return [{ type: "materialBag", bag: tables.rewardBags.get(id), amount: Number(amount) || 1 }]
        }
        case "vipPoints":
        case "vipTime":
            return [{ type: key }]
        case "gemIDs":
            return ids(value).map(() => ({ type: "other" }))
        default:
            return undefined
    }
}

/**
 * The rewards of `pack` as `[{ type, … }]`, in the order of the client's `createRewardList` (offset 7470324): every
 * `add<Currency>`, then every `amount<Resource>`, then each field that is a reward's own key, then the fields it reads
 * one by one. A bundle (`packageIDs`) gives the rewards of each package it holds.
 */
function rewardsOf(pack, tables, seen = new Set()) {
    const keys = Object.keys(pack)
    const adds = keys.filter(key => key.startsWith("add")).flatMap(key => {
        const currency = tables.currencies.get(key.slice("add".length))
        return currency ? [{ type: "currency", currency, amount: Number(pack[key]) || 1 }] : []
    })
    const amounts = keys.filter(key => key.startsWith("amount")).flatMap(key => {
        const resource = key.slice("amount".length)
        if (resource == "C1")
            return [{ type: "coins" }]
        return resource == "XP" ? [{ type: "xp" }] : [{ type: "resource", resource: resource.toLowerCase() }]
    })
    const keyed = keys.flatMap(key => keyedReward(key, pack[key], tables) ?? [])
    const read = keys.flatMap(key => {
        switch (key) {
            case "buildingID":
                return [{ type: "building", building: tables.buildings.get(String(pack.buildingID)), amount: Number(pack.buildingAmount) || 1 }]
            case "unitID":
                return [{ type: "unit", unit: tables.units.get(String(pack.unitID)), amount: Number(pack.unitAmount) || 1 }]
            case "constructionItemID":
                return [{ type: "constructionItem", item: tables.constructionItems.get(String(pack.constructionItemID)) }]
            case "packageIDs":
                return ids(pack.packageIDs).filter(id => !seen.has(id)).flatMap(id => {
                    const inner = tables.packages.get(id)
                    return inner ? rewardsOf(inner, tables, new Set([...seen, String(pack.packageID), id])) : []
                })
            case "equipmentAmount":
            case "gemAmount": {
                const listed = key == "equipmentAmount" ? ids(pack.equipmentIDs).length + ids(pack.enchantedEquipmentIDs).length : ids(pack.gemIDs).length
                const special = key == "equipmentAmount" ? pack.specialEquipmentOfRarenessID : pack.specialGemOfLevelID
                if (listed > 0)
                    return []
                return [{ type: Number(special) > 0 ? "randomOfRareness" : "random", amount: Number(pack[key]) || 0 }]
            }
            case "heroAmount":
                return [{ type: "randomOfRareness", amount: Number(pack.heroAmount) || 0 }]
            case "plagueMonkCount":
                return [{ type: "other" }]
            default:
                return []
        }
    })
    return [...adds, ...amounts, ...keyed, ...read]
}

/**
 * Whether the shop card shows the package itself rather than its first reward (`usePackageIcon`, offset 4096361): a
 * random reward, more than one reward, or more than one of a random item of a rareness.
 */
function usesPackageIcon(rewards) {
    const [first] = rewards
    return first?.type == "random" || rewards.length > 1 || (first?.type == "randomOfRareness" && first.amount > 1)
}

/** A finder for the key `english` holds for a text id, whatever its case: the client's texts ignore case. */
function textKeyFinder(english) {
    const byLowerCase = new Map(Object.keys(english).map(key => [key.toLowerCase(), key]))
    return id => (id in english ? id : byLowerCase.get(id.toLowerCase()))
}

const currencyNameId = currency => `currency_name_${currency.assetName || currency.Name}`

/** The text id and its parameters that name `reward` on a card, as the reward's `getNameTextId` gives them. */
function rewardNameId(reward, tables, unitNameKey) {
    switch (reward.type) {
        case "currency":
            return { id: currencyNameId(reward.currency) }
        case "coins":
            return { id: "cash" }
        case "resource":
            return { id: reward.resource }
        case "xp":
            return { id: "xp" }
        case "vipPoints":
            return { id: "dialog_VipScreen_premiumPoints_v2" }
        case "vipTime":
            return { id: "dialog_VipScreen_vipTime" }
        case "unit":
            return reward.unit?.type ? { id: unitNameKey(reward.unit.type) } : undefined
        case "building": {
            const building = reward.building
            if (!building?.name)
                return undefined
            return { id: building.buildingGroundType == "DECO" ? `${building.name}_${building.type}_name` : `${building.name}_name` }
        }
        case "constructionItem": {
            const item = reward.item
            const slot = SLOT_NAMES[Number(item?.slotTypeID ?? 0)]
            return item && slot ? { id: `ci_${slot}_${item.name}${item.isPremium == "1" ? "_premium" : ""}` } : undefined
        }
        case "equipment": {
            const equipment = reward.equipment
            const rareness = String(equipment?.rarenessID ?? UNIQUE)
            if (!equipment || (rareness != UNIQUE && rareness != UNIQUE_HERO))
                return undefined
            if (String(equipment.slotID) == HERO_SLOT)
                return { id: `hero_unique_${equipment.reuseAssetOfEquipmentID ?? equipment.equipmentID}` }
            return { id: `equipment_unique_${equipment.equipmentID}`, orId: `equipment_unique_${equipment.reuseAssetOfEquipmentID}` }
        }
        case "relic":
            return reward.relicType ? { id: `relicequip_slot${reward.relicType.slotID}_name_undefined` } : undefined
        case "lootBox":
            return reward.lootBox ? { id: `mysteryBox_boxName_${reward.lootBox.name}_${reward.lootBox.rarity}` } : undefined
        case "materialBag": {
            const bag = reward.bag
            const size = BAG_SIZES[Number(bag?.size) - 1]
            if (!size)
                return undefined
            if (bag.focused != "1")
                return { id: `ciMaterialSack_${size}_${BAG_RARENESSES[Number(bag.rareness) - 1]}` }
            const material = tables.currencyIds.get(String(bag.focusedMaterialID))
            return material ? { id: `ciMaterialSack_${size}_Focused`, params: [currencyNameId(material)] } : undefined
        }
        default:
            return undefined
    }
}

/**
 * A finder for the name of a package as the game's shop names it: `{ nameKey, params }`, where `params` are the text
 * keys that fill `{0}`, `{1}`… in the same language, or undefined when `english` has no text for it. This is the
 * package's `nameTextID` (offset 4096361), the name the Buy window gives it: its own `equipmentPackageName_<id>` when
 * the card shows the package or one relic, else the name of its first reward.
 */
function packageNameFinder(tables, english, unitNameKey) {
    const keyOf = textKeyFinder(english)
    return pack => {
        const rewards = rewardsOf(pack, tables)
        const [first] = rewards
        const ownName = usesPackageIcon(rewards) || (rewards.length == 1 && first.type == "relic") || pack.ignoreResourceStorageCapacity == "1"
        const own = ownName ? keyOf(`equipmentPackageName_${pack.packageID}`) : undefined
        if (own)
            return { nameKey: own, params: [] }
        const named = first && rewardNameId(first, tables, unitNameKey)
        const nameKey = named && (keyOf(named.id) ?? (named.orId && keyOf(named.orId)))
        const params = (named?.params ?? []).map(keyOf)
        return nameKey && params.every(Boolean) ? { nameKey, params } : undefined
    }
}

/**
 * The game's picture of a currency, from its `currencies` row: `Collectable_Currency_<assetName or Name>`
 * (`CollectableItemGenericCurrencyVE.getAssetName`, offset 10276931).
 */
const currencyAsset = currency => `Collectable_Currency_${currency.assetName || currency.Name}`

/** `name_group_type`, the client's `getVisualClassName` for a unit or a building (offset 2399476 and its kin). */
const visualClassName = row => [row.name, row.group, row.type].filter(part => part !== undefined && part !== "").join("_")

/** The layers of the picture of `reward`, back to front, as the client's visual element for it loads them. */
function rewardLayers(reward) {
    switch (reward.type) {
        case "currency":
            return [currencyAsset(reward.currency)]
        case "unit":
            return reward.unit ? [visualClassName(reward.unit)] : []
        case "building":
            return reward.building ? [visualClassName(reward.building)] : []
        case "constructionItem":
            return reward.item?.name ? [`ConstructionItem_${reward.item.name[0].toUpperCase()}${reward.item.name.slice(1)}`] : []
        case "equipment": {
            const equipment = reward.equipment
            const rareness = String(equipment?.rarenessID ?? UNIQUE)
            if (!equipment || (rareness != UNIQUE && rareness != UNIQUE_HERO))
                return []
            const reuse = equipment.reuseAssetOfEquipmentID ?? equipment.equipmentID
            return String(equipment.slotID) == HERO_SLOT ? [`Hero_Unique_${reuse}`] : [`Item_Unique_${reuse}`]
        }
        case "lootBox":
            return reward.lootBox ? [`Collectable_BG_rarity_${reward.lootBox.rarity}`, `Collectable_${reward.lootBox.name}`] : []
        default:
            return []
    }
}

/**
 * The picture of `pack` on a shop card, as asset layers back to front, or [] when it is not one the CDN serves alone.
 * A card that shows the package uses `Package<id>` when the game has one, else the bundle chest, the temporary one
 * when a reward is equipment that runs out (`CollectableItemEventPackageVE.iconCreate`, offset 10359179). Any other
 * card shows its first reward. `hasAsset` says whether the game's asset list holds a name.
 */
function packageLayers(pack, tables, hasAsset) {
    const rewards = rewardsOf(pack, tables)
    if (usesPackageIcon(rewards)) {
        const own = `Package${pack.packageID}`
        if (hasAsset(own))
            return [own]
        const temporary = rewards.some(reward => reward.type == "equipment" && Number(reward.equipment?.duration) > 0)
        return [temporary ? "EventPackageBundle_Temporary" : "EventPackageBundle_Default"]
    }
    const layers = rewards[0] ? rewardLayers(rewards[0]) : []
    return layers.every(hasAsset) ? layers : []
}

/** The `currencies` row of a Store currency key (`sceatToken`), whose case the key doesn't keep. */
function currencyRowFinder(tables) {
    const byLowerCase = new Map([...tables.currencies.values()].map(row => [String(row.Name).toLowerCase(), row]))
    return key => byLowerCase.get(key.toLowerCase())
}

module.exports = { gameTables, rewardsOf, usesPackageIcon, textKeyFinder, packageNameFinder, packageLayers, rewardLayers, rewardNameId, currencyAsset, currencyRowFinder }
