/** The production list of the barracks and the one both workshops share (docs/protocol/recruit-tools.md). */
const UNITS_LIST = 0
const TOOLS_LIST = 1

/** What a unit costs in the castle's own stock, by items-file field. Wood, stone and the rest come out of the castle. */
const CASTLE_COSTS = { costWood: "wood", costStone: "stone", costFood: "food", costCoal: "coal", costOil: "oil", costGlass: "glass", costIron: "iron", costHoney: "honey", costMead: "mead", costAqua: "aqua" }

const ACCOUNT_COSTS = {
    costC1: "coins",
    costComponent1: "screws", costComponent2: "blackPowder", costComponent3: "saws", costComponent4: "drills",
    costComponent5: "crowbars", costComponent6: "leatherStrips", costComponent7: "chains", costComponent8: "metalPlates",
    costDragonGlassArrows: "dragonGlassArrows", costTwinFlameAxes: "twinFlameAxes", costDragonScaleArmor: "dragonScaleArmor", costDragonScaleArrows: "dragonScaleArrows",
}

const RUBY_COST = "costC2"

const PRODUCERS = {
    Barracks: { list: UNITS_LIST, makes: unit => (unit.role == "melee" || unit.role == "ranged") && Number(unit.buildingLevel) > 0 && Number(unit.recruitmentTime) > 0 },
    Workshop: { list: TOOLS_LIST, makes: unit => unit.typ == "Attack" || unit.typ == "Defence" },
    Dworkshop: { list: TOOLS_LIST, makes: unit => unit.typ == "Attack" || unit.typ == "Defence" },
}

const costFields = unit => Object.keys(unit).filter(field => field.startsWith("cost") && Number(unit[field]) > 0)

/**
 * Where a plugin orders `unit` from, as `{ list }`, or why it can't, as `{ blocked }`:
 * - `rubies`: it costs rubies, alone or beside anything else.
 * - `rewardOnly`: it has no price, so it only comes from events and rewards.
 * - `otherBuilding`: the barracks and the workshops don't make it. A troop without a `buildingLevel` and a
 *   `recruitmentTime`, such as the Forsaken maiden, comes from no barracks.
 * - `unknownPrice`: it costs something the bot doesn't count.
 *
 * The items file's `kIDs` lists a kingdom for the ladder and the ram that did not hold: the capture ordered a ladder
 * in the Great Empire, which `kIDs` leaves out. So no item is held back by kingdom.
 */
function orderOf(unit) {
    const costs = costFields(unit ?? {})
    if (costs.includes(RUBY_COST))
        return { blocked: "rubies" }
    if (costs.length == 0)
        return { blocked: "rewardOnly" }
    const producer = PRODUCERS[unit.name]
    if (!producer?.makes(unit))
        return { blocked: "otherBuilding" }
    if (costs.some(field => !(field in CASTLE_COSTS) && !(field in ACCOUNT_COSTS)))
        return { blocked: "unknownPrice" }
    return { list: producer.list }
}

/**
 * What one `unit` costs, as `[holder, resource, amount]`: holder "castle" for a castle resource, "account" for coins
 * and the account's other balances. Empty for a unit `orderOf` blocks.
 */
const priceOf = unit => orderOf(unit).blocked ? [] : costFields(unit).map(field =>
    field in CASTLE_COSTS ? ["castle", CASTLE_COSTS[field], Number(unit[field])] : ["account", ACCOUNT_COSTS[field], Number(unit[field])])

/**
 * The tools the armourer sells for coins, by `wodID`, from the game's packages file: the packages it may list
 * (`comment2` "Armorer", as `docs/protocol/data/armorer-packages.tsv` reads them) that give a unit for coins alone.
 */
function armourerTools(packages) {
    const sold = new Set()
    for (const pack of packages ?? [])
        if (pack?.comment2 == "Armorer" && Number(pack.unitID) > 0 && Number(pack.packagePriceC1) > 0 && !(Number(pack.packagePriceC2) > 0))
            sold.add(Number(pack.unitID))
    return sold
}

module.exports = { UNITS_LIST, TOOLS_LIST, CASTLE_COSTS, ACCOUNT_COSTS, orderOf, priceOf, armourerTools }
