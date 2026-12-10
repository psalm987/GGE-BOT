/**
 * The food feasts a player can choose, by the game's feastID (items `feasts`). Ruby feasts cost rubies, so they are
 * never offered. A choice's cost and level range are read from the items at run time.
 */
const FEAST_CHOICES = [
    { id: 0, label: "Country feast" },
    { id: 1, label: "Knights' feast" },
    { id: 2, label: "King's feast" },
    { id: 3, label: "Aristocratic banquet" },
    { id: 5, label: "Hearty country feast" },
    { id: 6, label: "Hearty knights' feast" },
    { id: 7, label: "Hearty king's feast" },
    { id: 8, label: "Hearty aristocratic banquet" },
]
const AUTO = "Automatic: the biggest food feast your level allows"

const optionDefs = [
    {
        type: "Select", key: "feastType", selection: [AUTO, ...FEAST_CHOICES.map(choice => choice.label)], default: 0,
        // The food one feast uses, which only type 8 ever matched, is now the feast's own cost. Automatic is type 8 at level 70 and up.
        legacy: { from: { feastFoodReduction: "150000" }, cases: [], otherwise: 0 },
    },
    { type: "Rows", key: "feastCastles", default: [], columns: [{ key: "castle", type: "castle" }] },
    {
        type: "Text",
        key: "minimumFood",
        default: "150000", advanced: true
    },
    {
        type: "Text",
        key: "minimumFoodRate",
        default: "0", advanced: true
    },
]

if (require('node:worker_threads').isMainThread) {
    module.exports = { pluginOptions: optionDefs }
    return
}

const { ClientCommands, KingdomID, AreaType, castles } = require("../protocols.js")
const { events, botConfig, playerInfo, xtHandler } = require("../ggeBot.js")
const { pause } = require("../pacing.js")
const { readLegacy, MAIN_CASTLE } = require("../legacyOptions.js")
const err = require("../err.json")
const feastItems = require("../paths.js").loadItem("feasts")
const NAME = require("path").basename(__filename, ".js")
/** Read at every use: SetPluginOptions changes the settings while the bot runs, with no restart. */
function settings() {
    const options = readLegacy(optionDefs, botConfig.plugins[NAME] ?? {})
    return {
        options,
        minimumFood: options.minimumFood ? Number(options.minimumFood) : 150000,
        minimumFoodRate: options.minimumFoodRate ? Number(options.minimumFoodRate) : 0,
    }
}
const LEVEL_TOO_HIGH_OR_LOW = 12
/** The account's one feast can't be extended any further: every castle would get the same answer. */
const ALREADY_PURCHASED = 174

const MAIN_TYPES = [AreaType.mainCastle, AreaType.externalKingdom, AreaType.beriCastle]

const foodFeasts = feastItems
    .filter(feast => Number(feast.costFood) > 0)
    .map(feast => ({ id: Number(feast.feastID), cost: Number(feast.costFood), minLevel: Number(feast.minLevel), maxLevel: Number(feast.maxLevel) }))

/**
 * The feast to hold at `level`, or why there is none: "wrongLevel" with the chosen feast's level range, or
 * "unknownType" when the items do not list it. Automatic is the dearest food feast the level allows.
 */
function feastFor(level, options) {
    const choice = FEAST_CHOICES[Number(options.feastType) - 1]
    if (!choice) {
        const best = foodFeasts.filter(feast => feast.minLevel <= level && level <= feast.maxLevel).sort((a, b) => b.cost - a.cost)[0]
        return best ? { feast: best } : { reason: "unknownType" }
    }
    const feast = foodFeasts.find(feast => feast.id == choice.id)
    if (!feast)
        return { reason: "unknownType" }
    if (level < feast.minLevel || level > feast.maxLevel)
        return { reason: "wrongLevel", range: `${feast.minLevel}-${feast.maxLevel}` }
    return { feast }
}

/** Whether the castle is one the player listed, or any castle while none is listed. */
function listed(castle, options) {
    const rows = Array.isArray(options.feastCastles) ? options.feastCastles.filter(row => Number.isInteger(row?.castle?.kingdom)) : []
    if (rows.length == 0)
        return true
    return rows.some(({ castle: ref }) => ref.kingdom == castle.kingdomID &&
        (ref.id == MAIN_CASTLE ? MAIN_TYPES.includes(castle.areaInfo?.type) : ref.id == castle.id))
}

/** The account's running feast, from the login's `boi.bfs` and each accepted feast: its type (-1 for none) and when it ends. */
const running = { type: -1, endsAt: 0 }
function noteFeast(type, secondsLeft) {
    if (!Number.isFinite(Number(type)))
        return
    running.type = Number(type)
    running.endsAt = Date.now() + (Number(secondsLeft) || 0) * 1000
}
xtHandler.on("boi", obj => noteFeast(obj?.bfs?.T, obj?.bfs?.RT))

let feasting = false
let saidOtherRunning = false
let saidCantExtend = false

const tryToFeast = async () => {
    if (feasting)
        return
    feasting = true
    let feasts = 0, spent = 0
    const reasons = new Set()
    try {
        const { options, minimumFood, minimumFoodRate } = settings()
        const { feast, reason, range } = feastFor(Number(playerInfo.level), options)
        if (!feast) {
            if (reason == "wrongLevel")
                console.warn("feastTypeWrongLevel", range)
            else
                console.warn("feastTypeUnknown")
            return
        }
        // A feast of another type can't be extended by this one, so every request would be refused until it ends.
        if (running.type >= 0 && running.type != feast.id && running.endsAt > Date.now()) {
            if (!saidOtherRunning)
                console.log("feastOtherRunning", Math.ceil((running.endsAt - Date.now()) / 60_000), "feastOtherRunningMinutes")
            saidOtherRunning = true
            return
        }
        saidOtherRunning = false
        for (const castle of castles) {
            if (reasons.has("cantExtend"))
                break
            if(castle.kingdomID == KingdomID.stormIslands)
                continue
            if (castle.kingdomID == KingdomID.berimond)
                continue
            if (!listed(castle, options))
                continue
            let foodRate = castle.getProductionData.deltaFood - castle.getProductionData.FoodConsumptionRate *
                castle.getProductionData.foodConsumptionReductionPercentage
            if (foodRate < Math.max(0, minimumFoodRate)) {
                reasons.add("lowIncome")
                continue
            }

            if(castle.kingdomID == KingdomID.greatEmpire && castle.areaInfo.type == AreaType.mainCastle && castle.getProductionData.maxAmountFood < castle.food)
                continue

            while (minimumFood < (castle.food - feast.cost) && feast.cost <= castle.food) {
                if (feasts > 0)
                    await pause(2000, 6000)
                const reply = await ClientCommands.startFeast(feast.id, castle.id, castle.kingdomID)
                if (reply.result == ALREADY_PURCHASED) {
                    reasons.add("cantExtend")
                    break
                }
                if (reply.result != 0) {
                    if (reply.result == LEVEL_TOO_HIGH_OR_LOW)
                        console.warn("feastTypeWrongLevel", `${feast.minLevel}-${feast.maxLevel}`)
                    else
                        console.warn("feastRefused", err[reply.result] ?? reply.result)
                    reasons.add("refused")
                    break
                }
                noteFeast(reply.type, reply.deltaTime)
                feasts++
                spent += feast.cost
                castle.food -= feast.cost
            }
            if (!(minimumFood < castle.food - feast.cost && feast.cost <= castle.food) && !reasons.has("refused") && !reasons.has("cantExtend"))
                reasons.add("food")
        }
    } finally {
        feasting = false
    }

    if (feasts > 0) {
        saidCantExtend = false
        console.log("consumed", spent)
    }
    else if (reasons.has("cantExtend")) {
        if (!saidCantExtend)
            console.log("feastCantExtend")
        saidCantExtend = true
    }
    else if (reasons.has("food"))
        console.log("notEnoughFoodToFeast")
    else if (reasons.has("lowIncome"))
        console.log("feastLowIncome")
}

const ROUND_MS = 3 * 60 * 60_000
/** Feasts stack, so a round every ROUND_MS is enough; a round also comes as the running feast ends, so it never lapses for hours. */
async function round() {
    await tryToFeast().catch(e => console.warn("feast", e))
    const untilEnd = running.endsAt - Date.now()
    setTimeout(round, untilEnd > 0 ? Math.min(ROUND_MS, untilEnd + 5000) : ROUND_MS)
}

events.once("load", round)
