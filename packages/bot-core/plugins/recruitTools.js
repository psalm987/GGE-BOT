/** Troops have no stock to stop at: the barracks are kept full. `maxBatch` ticked orders all that a slot takes. */
const TROOP_COLUMNS = [
    { key: "castle", type: "castle" },
    { key: "troop", type: "troop", source: "make" },
    { key: "batch", type: "number", min: 1, max: 100_000, default: 100 },
    { key: "maxBatch", type: "checkbox", insteadOf: "batch" },
]

/** One order holds at most this many tools bought with coins or resources (docs/protocol/tools.md). */
const MAX_TOOLS_PER_ORDER = 80

const TOOL_COLUMNS = [
    { key: "castle", type: "castle" },
    { key: "tool", type: "tool", source: "make" },
    { key: "stock", type: "number", min: 1, max: 2_000_000_000, default: 1000 },
    { key: "batch", type: "number", min: 1, max: MAX_TOOLS_PER_ORDER, default: MAX_TOOLS_PER_ORDER },
]

const optionDefs = [
    { type: "Rows", key: "troopTargets", columns: TROOP_COLUMNS, retiredColumns: ["stock"], default: [] },
    { type: "Rows", key: "toolStockTargets", columns: TOOL_COLUMNS, default: [] },
    { type: "Number", key: "coinFloor", min: 0, max: 2_147_483_647, step: 1000, unit: "coins", default: 100_000 },
    { type: "Number", key: "resourceFloor", min: 0, max: 100_000_000, step: 1000, default: 0 },
    { type: "Checkbox", key: "supplyTools", default: false },
    { type: "Number", key: "feedKeep", min: 0, max: 10_000_000, step: 1_000, default: 20_000 },
    { type: "Checkbox", key: "dryRunOrders", default: false },
    { type: "Checkbox", key: "askAllianceHelp", default: false },
]

if (require('node:worker_threads').isMainThread)
    return module.exports = { pluginOptions: optionDefs }

const err = require("../err.json")
const { events, botConfig, xtHandler } = require("../ggeBot.js")
const { setCastle, castleQueue, castles, resources } = require("../protocols.js")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { UNITS_LIST, TOOLS_LIST, orderOf, priceOf } = require("../orderable.js")
const stock = require("./stock.js")
const { BUP_REFUSALS, refusalMemory } = require("../refusals.js")
const { askAllianceHelp, HELP_RECRUIT } = require("../allianceHelp.js")
const { gatesPaidFor } = require("../openGate.js")
const { versionGroups } = require("../gameItems.js")
const { PRODUCERS, recruitRules } = require("../recruitable.js")
const { heldTitles } = require("../heldTitles.js")
const { supply, GOODS } = require("../castleSupply.js")
const { craftFor } = require("./refineryToolsmith.js")
const paths = require("../paths.js")
const loadItem = paths.loadItem

const pluginOptions = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}
const reportStatus = require("../pluginStatus.js").statusReporter(__filename)
reportStatus("waiting", "statusRecruitToolsStarting")

/** The client's default for `bup`'s SK field. */
const CLIENT_SK = 73

const units = new Map(loadItem("units").map(unit => [Number(unit.wodID), unit]))

const asRows = value => Array.isArray(value) ? value : []
const asNumber = (value, fallback) => Number.isFinite(Number(value)) && value !== "" && value !== null ? Number(value) : fallback

/**
 * The rows the player set. A count saved with a fraction is rounded up: the game refuses to make half a unit
 * (INVALID_PARAMETER_VALUE). A troop row has no stock to reach, and one on Max has no batch of its own.
 */
function targetRows() {
    const read = (list, key, item) => asRows(pluginOptions[key]).map(row => ({
        list, wodID: Number(row[item]), ref: row.castle,
        stock: list == UNITS_LIST ? Infinity : Math.ceil(Number(row.stock)),
        batch: row.maxBatch === true ? Infinity : Math.ceil(Number(row.batch)),
    }))
    return [...read(UNITS_LIST, "troopTargets", "troop"), ...read(TOOLS_LIST, "toolStockTargets", "tool")]
        .filter(row => units.has(row.wodID) && row.stock > 0 && row.batch > 0 && Number.isInteger(row.ref?.kingdom) && Number.isInteger(row.ref?.id))
        .map(row => ({ ...row, unit: units.get(row.wodID), orderable: orderOf(units.get(row.wodID)).list === row.list }))
}

const castleOf = ref => castles.find(castle => castle.kingdomID == ref.kingdom && castle.id == ref.id)

/** Every version of each item that has more than one, earliest first, as the pickers group them (gameItems.js). */
const versions = versionGroups([...units.values()], (() => {
    try {
        return JSON.parse(require("node:fs").readFileSync(require("node:path").join(paths.lang, "en.json"), "utf8"))
    } catch {
        return {}
    }
})())
const titles = loadItem("titles")
const rules = recruitRules({ buildings: loadItem("buildings"), researches: loadItem("researches"), sceatSkills: loadItem("sceatSkills"), titles })
/**
 * The account's Sceat skills (`skl` SIDS) and bought research (`rei` BR) as the game last listed them, at login or when
 * asked, and the titles it holds of each type once the game has sent its points and rank there; undefined before.
 */
const known = { skills: undefined, research: undefined, titles: {} }
const standing = { FACTION: {}, FAME: {} }
function readStanding(type, field, value) {
    if (value === undefined)
        return
    standing[type][field] = Number(value)
    if (Number.isFinite(standing[type].points) && Number.isFinite(standing[type].rank))
        known.titles[type] = heldTitles(titles, type, standing[type])
}
xtHandler.on("ufp", reply => readStanding("FACTION", "points", reply?.CFP))
xtHandler.on("ufa", reply => readStanding("FAME", "points", reply?.CF))
xtHandler.on("uar", reply => {
    readStanding("FACTION", "rank", reply?.BTM?.CTXT)
    readStanding("FAME", "rank", reply?.FTM?.CTXT)
})
xtHandler.on("skl", reply => Array.isArray(reply?.SIDS) && (known.skills = reply.SIDS.map(Number)))
xtHandler.on("rei", reply => Array.isArray(reply?.BR) && (known.research = reply.BR.map(Number)))
/** The account as recruitable.js reads it: what the game listed and every castle the bot knows. */
const account = () => ({ ...known, castles })

/**
 * `row` with the version of its item to order in `castle`. That is the highest version the bot sees unlocked, by a
 * building standing in the castle (a decoration) or by a Sceat skill or research the account has, and otherwise the
 * earliest, the one a player picked before the pickers showed only the highest. The game refuses a version the castle
 * can't make, and a refusal counts against the account, so an unlock the bot can't see is never assumed.
 */
function withVersionFor(row, castle) {
    const candidates = (versions.get(row.wodID) ?? []).filter(id => orderOf(units.get(id)).list === row.list)
    if (candidates.length < 2)
        return row
    const { enabled, disabled } = rules.effectsIn(castle, account())
    const wodID = candidates.findLast((id, i) => i > 0 && enabled.has(id) && !disabled.has(id)) ?? candidates[0]
    return wodID == row.wodID ? row : { ...row, wodID, unit: units.get(wodID) }
}

/** The highest lower level of a troop that `castle` can make while the account doesn't hold the title that unlocks `row`'s, or undefined. */
function lowerLevelFor(row, castle) {
    const level = unit => Number(unit.level) || 0
    return [...units.values()]
        .filter(unit => unit.type === row.unit.type && unit.name === row.unit.name && level(unit) < level(row.unit) && orderOf(unit).list === row.list)
        .sort((a, b) => level(b) - level(a))
        .find(unit => !rules.whyNot(unit, castle, account()))
}

const buildingItems = new Map(loadItem("buildings").filter(building => building.name in PRODUCERS).map(building => [Number(building.wodID), building]))

const constructionItems = new Map(loadItem("constructionItems").map(item => [Number(item.constructionItemID), item]))

function bestBarracksSlot(castle) {
    const slots = (castle.buildings ?? []).flatMap(building => {
        const item = buildingItems.get(building.wodID)
        if (item?.name != "Barracks")
            return []
        const accepted = String(item.constructionItemGroupIDs ?? "").split(",")
        const fitted = (castle.constructionItems ?? []).filter(owner => Number(owner.ownerID) == building.ownerID)
            .flatMap(owner => owner.constructionItemSlot).map(slot => constructionItems.get(Number(slot.constructionItemID)))
            .filter(fit => fit && accepted.includes(String(fit.constructionItemGroupID)))
        const buildingSize = Number(item.stackSize) || 0
        return [{ buildingSize, withItems: buildingSize + fitted.reduce((sum, fit) => sum + (Number(fit.stackSize) || 0), 0) }]
    })
    const best = slots.sort((a, b) => b.withItems - a.withItems)[0]
    return { buildingSize: best?.buildingSize || Infinity, withItems: best?.withItems || Infinity, itemsRead: Array.isArray(castle.constructionItems) }
}

/** What the game's refusals taught about each row, by `rowKey`. */
const learned = refusalMemory()
const rowKey = row => `${row.list}:${row.ref.kingdom}:${row.ref.id}:${row.wodID}`

/**
 * The most one order of `row` may hold. A barracks row is held to its slot when the castle's build items were read.
 * When they weren't, the join most likely carries no fitted item, so the row is held to the building's own `stackSize`
 * and the bot never orders above what it can't see the game taking.
 */
function capPerOrder(row, list, castle) {
    const cap = learned.cap(rowKey(row))
    if (list == TOOLS_LIST)
        return Math.min(cap, MAX_TOOLS_PER_ORDER)
    if (row.unit.name != "Barracks")
        return cap
    const { buildingSize, withItems, itemsRead } = bestBarracksSlot(castle)
    return itemsRead ? Math.min(cap, withItems) : Math.min(cap, buildingSize)
}

/** What one order on Max holds in a castle whose barracks the bot can't see: a slot of the smallest barracks. */
const UNSEEN_SLOT = 80

/** Row -> the count of orders when it last ordered, so that rows with as many batches in the barracks take turns. */
const lastTurn = new Map()
let turns = 0
/**
 * The row that gets the next free slot. Troops share a castle's barracks: the one with the fewest batches in it, then the
 * one that has waited longest. Tools are filled in the order of the player's rows, since each stops at its stock.
 */
function nextRow(open, rows, list, batches) {
    if (list == TOOLS_LIST)
        return open[0]
    const held = i => batches.get(rows[i].wodID) ?? 0
    const turn = i => lastTurn.get(rowKey(rows[i])) ?? 0
    return [...open].sort((a, b) => held(a) - held(b) || turn(a) - turn(b))[0]
}

/** The reasons already logged for a castle and unit, so a plan that can't be made says so once, not every check. */
const reportedCantMake = new Map()
/** The log line's words after "A castle in your plan can't make" and the unit, for each reason recruitable.js gives. */
const CANT_MAKE_WORDS = {
    noBuilding: ({ building }) => ["recruitHasNo", building],
    buildingLevel: ({ level, building }) => ["recruitNeedsLevel", level, "recruitOfA", building],
    researchUnknown: () => ["recruitResearchUnknown"],
    researchReplaced: () => ["recruitResearchReplaced"],
    researchLocked: () => ["recruitNeedsResearch"],
    notOffered: ({ building }) => ["recruitNotOffered", building],
    palaceLocked: () => ["recruitNeedsPalace"],
}

/** Outcomes of one row, best first. */
const OUTCOMES = ["ordered", "met", "gatesOpen", "queueUnknown", "queueFull", "coinFloor", "noResources", "tooMany", "refused", "levelLocked", "notOrderable", "noBuilding", "buildingLevel", "researchReplaced", "researchLocked", "notOffered", "palaceLocked", "researchUnknown", "noCastle", "noAnswer"]
/** The blockers in the order the status names them when nothing was ordered. */
const BLOCKERS = ["notOrderable", "noCastle", "noBuilding", "buildingLevel", "researchReplaced", "researchLocked", "notOffered", "palaceLocked", "levelLocked", "gatesOpen", "researchUnknown", "noAnswer", "queueUnknown", "queueFull", "coinFloor", "noResources", "tooMany", "refused"]
const STATUS_KEY = {
    notOrderable: "statusRecruitToolsNotOrderable", noCastle: "statusRecruitToolsNoCastle", noAnswer: "statusRecruitToolsNoAnswer", queueUnknown: "statusRecruitToolsQueueUnknown",
    queueFull: "statusRecruitToolsQueueFull", coinFloor: "statusRecruitToolsCoinFloor", noResources: "statusRecruitToolsNoResources", refused: "statusRecruitToolsRefused",
    noBuilding: "statusRecruitToolsNoBuilding", buildingLevel: "statusRecruitToolsBuildingLevel",
    researchUnknown: "statusRecruitToolsResearchUnknown", researchReplaced: "statusRecruitToolsResearchReplaced",
    researchLocked: "statusRecruitToolsResearchLocked", notOffered: "statusRecruitToolsNotOffered", palaceLocked: "statusRecruitToolsPalaceLocked",
    tooMany: "statusRecruitToolsTooMany", levelLocked: "statusRecruitToolsLevelLocked", gatesOpen: "statusRecruitToolsGatesOpen",
}

/** Resources are brought in for at most this many full orders of a tool ahead, so a large stock isn't shipped at once. */
const SUPPLY_ORDERS_AHEAD = 5

/**
 * What the tool rows still to be ordered are short of: `lacking`, each castle's resources as castleSupply.js takes them,
 * and `components`, the account balances the Toolsmith makes. `missing` is `[{ castle, unit, count }]`.
 */
function shortfall(missing, resourceFloor) {
    const needed = new Map(), components = {}
    for (const { castle, unit, count } of missing)
        for (const [holder, resource, price] of priceOf(unit)) {
            const n = price * Math.min(count, SUPPLY_ORDERS_AHEAD * MAX_TOOLS_PER_ORDER)
            if (holder != "castle")
                components[resource] = (components[resource] ?? 0) + n
            else if (resource in GOODS) {
                const entry = needed.get(castle) ?? {}
                entry[resource] = (entry[resource] ?? resourceFloor) + n
                needed.set(castle, entry)
            }
        }
    const short = (goods, holder) => Object.fromEntries(Object.entries(goods).map(([name, n]) => [name, n - (Number(holder[name]) || 0)]).filter(([, n]) => n > 0))
    return { lacking: new Map([...needed].map(([castle, goods]) => [castle, short(goods, castle)])), components: short(components, resources) }
}

const fewMinutes = () => boxMullerRandom(60_000, 3 * 60_000)

/** The game's help button takes a batch of at least this many soldiers, and the bot asks only while it has more than a minute to go. */
const MIN_HELP_BATCH = 5, HELP_TIME_LEFT_MS = 60_000
/** The barracks list (`spl` LID 0) each castle's last order showed, `{ spl, at }`, by `kingdom:id`. */
const barracksSeen = new Map()

/** The barracks as the bot last saw them: from the castle's join (`spl0`) or from its last order, whichever is newer. */
function barracksOf(castle) {
    const joined = castleQueue(castle.kingdomID, castle.id, UNITS_LIST)
    return [barracksSeen.get(`${castle.kingdomID}:${castle.id}`), joined].filter(seen => seen?.spl).sort((a, b) => b.at - a.at)[0]
}

/**
 * Whether the game's help button would take the barracks: a batch made by the player (`PID`) with no help yet (`RAH`)
 * and at least 5 soldiers (`TUA`), either the one in production with more than a minute left or one waiting in a slot.
 */
function barracksNeedHelp({ spl, at }) {
    const unhelped = batch => Number(batch?.PID) > 0 && !batch.RAH && Number(batch.TUA) >= MIN_HELP_BATCH
    const making = spl.PS?.P ?? spl.PS
    return unhelped(making) && at + (Number(making.RCT) || 0) * 1000 > Date.now() + HELP_TIME_LEFT_MS ||
        (Array.isArray(spl.QS) ? spl.QS : []).some(slot => unhelped(slot?.P))
}

/**
 * Whether the reply to an order shows the game took it: the production list now has it in production when nothing
 * was, or one empty slot fewer. A reply that shows neither is not trusted, since a filled slot was never captured.
 */
function took(before, reply, order) {
    if (!reply.spl)
        return false
    const after = stock.parseQueue(reply.spl)
    if (after.unknown)
        return false
    return before.idle ? !after.psIdle && Number(reply.spl.PS?.WID) == order.WID : after.emptySlots == before.empty - 1
}

async function cycle(active) {
    const rows = targetRows()
    if (rows.length == 0) {
        reportStatus("waiting", "statusRecruitToolsNoTargets")
        return 60 * 60_000
    }
    const dryRun = Boolean(pluginOptions.dryRunOrders)
    const coinFloor = asNumber(pluginOptions.coinFloor, 100_000), resourceFloor = asNumber(pluginOptions.resourceFloor, 0)

    await stock.refreshHome()
    const outcomes = rows.map(() => new Set())
    const details = []
    const dryOrdered = new Map(), drySpent = new Map()
    let orders = 0, items = 0, soonest
    const canMake = new Set()

    const places = new Map()
    rows.forEach((row, i) => {
        const castle = row.orderable ? castleOf(row.ref) : undefined
        if (!row.orderable)
            return outcomes[i].add("notOrderable")
        if (!castle)
            return outcomes[i].add("noCastle")
        const key = `${castle.kingdomID}:${castle.id}`
        places.set(key, { castle, indexes: [...places.get(key)?.indexes ?? [], i] })
    })

    const stockOf = (holder, castle) => holder == "castle" ? castle : resources
    const spentKey = (holder, resource, castle) => holder == "castle" ? `${castle.id}:${resource}` : resource
    const available = (holder, resource, castle) => Number(stockOf(holder, castle)[resource]) - (drySpent.get(spentKey(holder, resource, castle)) ?? 0)
    const spend = (holder, resource, castle, amount) => {
        const key = spentKey(holder, resource, castle)
        if (dryRun)
            drySpent.set(key, (drySpent.get(key) ?? 0) + amount)
        else if (resource != "coins")
            stockOf(holder, castle)[resource] -= amount
    }
    const floorOf = (holder, resource) => resource == "coins" ? coinFloor : holder == "castle" ? resourceFloor : 0
    /** How many of `unit` the castle can pay for above the floors, and which floor stops it when that is 0. */
    function affordable(unit, castle) {
        const prices = priceOf(unit)
        if (prices.length == 0)
            return { count: 0, blocker: "notOrderable" }
        let count = Infinity, blocker
        for (const [holder, resource, price] of prices) {
            const have = available(holder, resource, castle)
            const left = Math.floor(((Number.isFinite(have) ? have : 0) - floorOf(holder, resource)) / price)
            if (left < count) {
                count = Math.max(0, left)
                blocker = resource == "coins" ? "coinFloor" : "noResources"
            }
        }
        return { count, blocker }
    }

    for (const { castle, indexes: rowsHere } of places.values()) {
        if (!active())
            return
        const gated = gatesPaidFor(castle)
        if (gated && rowsHere.some(i => rows[i].list == UNITS_LIST)) {
            console.log("gatesOpenNoSoldiers", castle.kingdomID, castle.id)
            rowsHere.filter(i => rows[i].list == UNITS_LIST).forEach(i => outcomes[i].add("gatesOpen"))
        }
        const indexes = gated ? rowsHere.filter(i => rows[i].list != UNITS_LIST) : rowsHere
        if (indexes.length == 0)
            continue
        await setCastle(castle, async () => {
            for (const i of indexes)
                rows[i] = withVersionFor(rows[i], castle)
            for (const list of [UNITS_LIST, TOOLS_LIST]) {
                const mine = indexes.filter(i => {
                    if (rows[i].list != list)
                        return false
                    const holding = learned.holding(rowKey(rows[i]))
                    if (holding) {
                        outcomes[i].add(holding)
                        return false
                    }
                    const key = `${castle.kingdomID}:${castle.id}:${rows[i].wodID}`
                    const verdict = rules.whyNot(rows[i].unit, castle, account())
                    if (!verdict)
                        return true
                    const lower = verdict.outcome == "researchLocked" && rules.needsTitle(rows[i].unit) && lowerLevelFor(rows[i], castle)
                    if (lower) {
                        if (reportedCantMake.get(key) != lower.wodID)
                            console.log("recruitLowerLevel", rows[i].unit.type, " ", rows[i].unit.level, " → ", lower.level)
                        reportedCantMake.set(key, lower.wodID)
                        rows[i] = { ...rows[i], wodID: Number(lower.wodID), unit: lower }
                        const held = learned.holding(rowKey(rows[i]))
                        if (held)
                            outcomes[i].add(held)
                        return !held
                    }
                    outcomes[i].add(verdict.outcome)
                    details[i] = verdict
                    if (reportedCantMake.get(key) != verdict.outcome) {
                        reportedCantMake.set(key, verdict.outcome)
                        console.warn("recruitCantMake", rows[i].unit.type, ...CANT_MAKE_WORDS[verdict.outcome](verdict))
                    }
                    return false
                })
                mine.forEach(i => canMake.add(i))
                if (mine.length == 0)
                    continue
                const queue = await stock.readQueue(castle, list)
                if (!queue) {
                    mine.forEach(i => outcomes[i].add("noAnswer"))
                    continue
                }
                if (queue.unknown) {
                    console.warn("recruitToolsQueueUnknown", castle.kingdomID, castle.id, list)
                    mine.forEach(i => outcomes[i].add("queueUnknown"))
                    continue
                }
                if (queue.seconds !== undefined && queue.seconds > 0)
                    soonest = Math.min(soonest ?? Infinity, queue.seconds)
                const room = { idle: queue.psIdle, empty: queue.emptySlots }
                let batches = queue.batches
                const open = new Set(mine)
                while (open.size > 0) {
                    const i = nextRow([...open], rows, list, batches)
                    const row = rows[i]
                    /** Ends the row's turn for this check, for `outcome`. */
                    const close = outcome => {
                        outcomes[i].add(outcome)
                        open.delete(i)
                    }
                    const dryKey = `${castle.id}:${row.wodID}`
                    const deficit = row.stock - stock.toolStock(row.wodID, { castle: { kingdom: castle.kingdomID, id: castle.id } }).total - (dryOrdered.get(dryKey) ?? 0)
                    if (deficit <= 0) {
                        close("met")
                        continue
                    }
                    if (!room.idle && room.empty == 0) {
                        close("queueFull")
                        continue
                    }
                    const { count, blocker } = affordable(row.unit, castle)
                    const perOrder = Math.min(row.batch, capPerOrder(row, list, castle))
                    const amount = Math.min(perOrder == Infinity ? UNSEEN_SLOT : perOrder, deficit, count)
                    if (!(amount > 0)) {
                        close(blocker)
                        continue
                    }
                    if (!active())
                        return
                    if (list == UNITS_LIST && gatesPaidFor(castle)) {
                        console.log("gatesOpenNoSoldiers", castle.kingdomID, castle.id)
                        close("gatesOpen")
                        continue
                    }
                    const order = { LID: list, WID: row.wodID, AMT: amount, PO: -1, PWR: 0, SK: CLIENT_SK, SID: castle.kingdomID, AID: castle.id }
                    if (dryRun) {
                        console.log("dryRunBup", JSON.stringify(order))
                        dryOrdered.set(dryKey, (dryOrdered.get(dryKey) ?? 0) + amount)
                        batches = new Map(batches).set(row.wodID, (batches.get(row.wodID) ?? 0) + 1)
                        if (room.idle)
                            room.idle = false
                        else
                            room.empty--
                    } else {
                        const { reply, result } = await ask("bup", order)
                        if (result !== 0) {
                            console.warn("recruitToolsRefused", JSON.stringify(order), " ", result === undefined ? "TIMED_OUT" : err[result] ?? result)
                            const outcome = BUP_REFUSALS[result] ?? "refused"
                            learned.refused(rowKey(row), outcome, amount)
                            if (outcome == "levelLocked")
                                console.warn("recruitToolsLevelLocked", String(row.unit.type))
                            if (outcome == "queueFull") {
                                room.idle = false
                                room.empty = 0
                            }
                            close(outcome)
                            continue
                        }
                        learned.accepted(rowKey(row))
                        if (!took(room, reply, order)) {
                            console.warn("recruitToolsQueueUnknown", castle.kingdomID, castle.id, list, JSON.stringify(reply.spl))
                            room.idle = false
                            room.empty = 0
                            close("queueUnknown")
                            continue
                        }
                        if (list == UNITS_LIST)
                            barracksSeen.set(`${castle.kingdomID}:${castle.id}`, { spl: reply.spl, at: Date.now() })
                        const after = stock.parseQueue(reply.spl)
                        room.idle = after.psIdle
                        room.empty = after.emptySlots
                        batches = after.batches
                        stock.noteQueued(castle, row.wodID, amount, list)
                        if (reply.gcu)
                            xtHandler.emit("gcu", reply.gcu)
                    }
                    for (const [holder, resource, price] of priceOf(row.unit))
                        spend(holder, resource, castle, price * amount)
                    lastTurn.set(rowKey(row), ++turns)
                    orders++
                    items += amount
                    outcomes[i].add("ordered")
                    await pause(1500, 4000)
                }
            }
        })
        const barracks = pluginOptions.askAllianceHelp && !gatesPaidFor(castle) && indexes.some(i => rows[i].list == UNITS_LIST) && barracksOf(castle)
        if (barracks && barracksNeedHelp(barracks) && active())
            await askAllianceHelp(castle, { type: HELP_RECRUIT, id: 0, ticket: barracks.at, dryRun })
        await pause(2000, 6000)
    }

    if (pluginOptions.supplyTools) {
        const missing = [...canMake].filter(i => rows[i].list == TOOLS_LIST).map(i => {
            const { ref, unit, wodID, stock: target } = rows[i]
            return { castle: castleOf(ref), unit, count: target - stock.toolStock(wodID, { castle: ref }).total }
        }).filter(({ castle, count }) => castle && count > 0)
        const { lacking, components } = shortfall(missing, resourceFloor)
        const keep = asNumber(pluginOptions.feedKeep, 20_000)
        if (dryRun && Object.keys(components).length)
            console.log("supplyWouldCraft", JSON.stringify(components))
        craftFor(dryRun ? {} : components, keep)
        await supply("recruitTools", lacking, { keep, dryRun })
    }

    const finals = outcomes.map(set => OUTCOMES.find(outcome => set.has(outcome)) ?? "noAnswer")
    if (orders > 0)
        reportStatus("running", "statusRecruitToolsOrdered", { orders, items })
    else if (finals.every(outcome => outcome == "met"))
        reportStatus("waiting", "statusRecruitToolsTargetsMet")
    else {
        const blocker = BLOCKERS.find(b => finals.includes(b))
        const at = finals.indexOf(blocker)
        const { building, level } = details[at] ?? {}
        reportStatus("waiting", STATUS_KEY[blocker], { item: String(rows[at].unit.type), ...(building && { building }), ...(level && { level }) })
    }
    return (soonest !== undefined ? soonest * 1000 : 15 * 60_000) + fewMinutes()
}

/** After a save the bot looks again this soon, not when the order in production is done. */
const afterSave = () => boxMullerRandom(5_000, 15_000)
/** The settings the last check started with. Undefined before the first, which a save doesn't bring forward. */
let checkedWith
const saved = () => JSON.stringify(pluginOptions)

events.once("load", () => {
    const wake = chore("recruitTools", async active => {
        checkedWith = saved()
        const next = await cycle(active)
        return next !== undefined && saved() != checkedWith ? afterSave() : next
    }, boxMullerRandom(3 * 60_000, 8 * 60_000))
    const onSave = () => checkedWith !== undefined && saved() != checkedWith && wake(afterSave())
    events.on("configModified", onSave)
    events.once("unload", () => events.off("configModified", onSave))
})
