/**
 * The attack loop for glory events whose camps are alliance invasion camps, such as Foreign Lords (event 71) and
 * Bloodcrows (event 103). A plugin passes its event; see docs/protocol/invasions.md, banners.md and dethrone.md.
 */
const DIFFICULTIES = [
    "Highest unlocked without rubies",
    "Easy", "Easy+", "Intermediate", "Intermediate+",
    "Hard (rented with rubies)", "Hard+ (rented with rubies)", "Expert (rented with rubies)", "Expert+ (rented with rubies)",
    "Master (rented with rubies)", "Master+ (rented with rubies)", "Archmaster (rented with rubies)",
    "Keep the game's current difficulty",
]
/** The `gloryDifficulty` choice that sets nothing and plays on the difficulty the player picked in the game. */
const KEEP_DIFFICULTY = DIFFICULTIES.indexOf("Keep the game's current difficulty")

const { toolAllowedAt } = require("../../attackTargets.js")
const { armyOptions, unitOrderOption, parseAutofill, readArmy, fillFromPlan, withoutFirstWave, orderUnits, HORSES } = require("../../army.js")

/** What a dethrone may be paid with, tried from the top. Each row's limits count that row's currency. */
const dethroneOption = {
    type: "Rows", key: "dethrone", default: [], ordered: true, legacyChoice: "dethroneWay",
    columns: [
        {
            key: "dethroneWay", type: "choice", selection: [
                "Exile, paid in coins", "Fortify, paid in rubies", "Exile, paid in gold tokens", "Exile, paid in silver tokens",
                "Exile, paid in samurai tokens", "Exile, paid in Khan medals", "Exile, paid in Khan tablets",
            ],
        },
        { key: "dethroneMaxEach", type: "number", min: 1, max: 1_000_000_000 },
        { key: "dethroneMaxTotal", type: "number", min: 1, max: 2_000_000_000 },
        { key: "dethroneKeep", type: "number", min: 0, max: 2_000_000_000, default: 0 },
    ],
}

const gloryOptions = [
    { type: "Select", key: "gloryDifficulty", selection: DIFFICULTIES, default: 0 },
    { type: "Number", key: "scoreShutoff", min: 0, max: 100_000_000, step: 1, default: 0 },
    { type: "Number", key: "stopMinutesBefore", min: 0, max: 240, step: 5, unit: "minutes", default: 30 },
    ...require("../../commanderOptions.js").commanderOptions(),
    { type: "Select", key: "horse", selection: ["No horse", "Coin horse", "Feather"], default: 0 },
    { type: "Checkbox", key: "spyWaveOne", default: false },
    { type: "Checkbox", key: "spyWaveRanged", default: true },
    ...armyOptions({
        sides: { left: true, front: true, right: true, courtyard: "courtyardWave" }, waves: "all", tools: ["waveTemplate"],
        unitOrder: "unitOrder", supply: "soldiers", minTroops: "minTroopsHome",
    }),
    { type: "Number", key: "minTroopsHome", min: 0, max: 1_000_000, step: 1, unit: "troops", default: 0, army: "autofill" },
    { type: "Number", key: "toolWaves", min: 1, max: 4, step: 1, default: 2, army: "autofill" },
    { type: "Select", key: "waveTemplate", selection: ["Wall, gate and moat", "Wall, gate and mantlet"], default: 0, army: "autofill" },
    { type: "Select", key: "soldiers", selection: ["All", "Food only", "Mead only"], default: 0, army: "autofill" },
    unitOrderOption(),
    { type: "Number", key: "bannersPerAttack", min: 0, max: 1000, step: 1, default: 0, army: "autofill" },
    { type: "Select", key: "bannerOrder", selection: ["In the order of the list below", "Highest bonus first", "Lowest bonus first"], default: 2, army: "autofill" },
    { type: "OrderedList", key: "bannerList", catalog: "banners", default: [], army: "autofill" },
    { type: "OrderedList", key: "supportTools", catalog: "supportTools", default: [], army: "autofill" },
    { type: "Checkbox", key: "courtyardWave", default: true, army: "autofill" },
    dethroneOption,
    { type: "Checkbox", key: "attackUnderProtection", default: false },
    { type: "Checkbox", key: "deleteReports", default: false },
    { type: "Checkbox", key: "dryRun", default: false },
]
const gloryChecks = require("../../commanderOptions.js").commanderChecks

if (require("node:worker_threads").isMainThread)
    return module.exports = { hidden: true, gloryOptions, gloryChecks }

const path = require("node:path")
const pretty = require("pretty-time")
const err = require("../../err.json")
const { castles, movements, movementEvents, AreaType, KingdomID, ClientCommands, resources } = require("../../protocols.js")
const { waitToAttack, getAttackInfo, assignUnit, fillEventTools, sendAttack, getTotalAmountToolsFlank, getTotalAmountToolsFront,
    getAmountSoldiersFlank, getAmountSoldiersFront, courtyardRoom, openAttackScreen, waitForCastleTroops, waitForCastleUnlock, refuseLockedCastle, spyTarget, spyWave, NO_SPY_REPORT_WAIT_MS } = require("./attack.js")
const { waitForCommanderAvailable, freeCommander, commanderRefused } = require("../commander.js")
const { areasAround, rectsAround } = require("../../mapScan.js")
const { sendXT, waitForResult, xtHandler, events, playerInfo, botConfig } = require("../../ggeBot.js")
const { presetsListed } = require("../../gamePresets.js")
const { statusReporter } = require("../../pluginStatus.js")
const { pluginMemory } = require("../../pluginMemory.js")
const { readLegacy } = require("../../legacyOptions.js")
const { runAs, keepOwner } = require("../../requestOwner.js")
const { loadItem } = require("../../paths.js")
const { rentCost, unlocked } = require("../../eventDifficulty.js")
const { battleReportHeader, readBattleLog } = require("../../battleReports.js")

const difficultyRows = loadItem("eventAutoScalingDifficulties")
const dethroneCosts = loadItem("rerollCosts").filter(row => row.type == "alien").sort((a, b) => a.rerollCount - b.rerollCount)

const kingdomID = KingdomID.greatEmpire
/** `fnm` finds Foreign Lords and Bloodcrow camps under this owner id (BASIC_INVASION_CAMP_PLAYER_ID). */
const INVASION_CAMP_OWNER = -701
const MIN_TROOPS = 100
/** The `sede` refusal that says the event already has a difficulty. */
const ALREADY_PICKED = "ALREADY_SELECTED_EVENT_DIFFICULTY_ID"
const DETHRONE_MIN_LEVEL = 70
const NO_CAMPS_RETRY_MS = 10 * 60 * 1000
const PROTECTION_RETRY_MS = 30 * 60 * 1000
const ATTACK_LIMIT_RETRY_MS = 30 * 60 * 1000
/** The map around the castle read again before each attack, this many tiles each way, as the first search reaches. */
const RESCAN_RADIUS = 50
/**
 * A castle the game says is not there for the player yet (NO_PLAYER_SPAWNED_YET, 291), or refuses as not ready, is
 * left out this long, longer each time it says so again (Lazy Lord's sharedRealmInvasionLogic.js NOT_BACK_WAITS_MS).
 */
const NOT_BACK_WAITS_MS = [5, 15, 30, 60].map(minutes => minutes * 60_000)
/** With every castle beaten, out of sight or under attack, the plugin looks again after this long. */
const NO_TARGET_RETRY_MS = 30_000
/** Refusals that mean "this castle is not ready for you", which leave it out for a while instead of stopping the run. */
const NOT_BACK = ["NO_PLAYER_SPAWNED_YET", "ATTACK_SCREEN_REFUSED", "COOLING_DOWN"]
/** `uap` peace mode statuses that protect the account: before the peace starts, and during it. */
const PEACE_PROTECTS = [0, 1]

const DEFAULTS = Object.fromEntries(gloryOptions.map(def => [def.key, def.default]))
const SOLDIERS = [() => true, info => info.foodSupply, info => info.meadSupply]
const BANNER_ORDERS = ["listed", "highest", "lowest"]
const SIEGE_BONUS = { wall: "wallBonus", gate: "gateBonus", moat: "moatBonus", mantlet: "defRangeBonus" }
/** The siege tool each tool slot of a side takes, by wave template. A side has as many slots as the camp level opens. */
const TEMPLATES = [
    { flank: ["wall", "moat"], front: ["wall", "gate", "moat"] },
    { flank: ["wall", "mantlet"], front: ["wall", "gate", "mantlet"] },
]
/**
 * How each dethrone pays, one row per `dethroneWay` choice, so a stored choice keeps its index. The cost is the
 * `rerollCosts` row at the player's dethrone count so far, capped at `lastRow` (the client's own cap). The Fortify cap
 * of 20 is one past the table, so that cost is unknown. An exile sends a key from the event's `RCKS`, so it is only
 * offered when the event lists that key; Fortify is not gated.
 */
const coinPurse = { balance: () => Number(playerInfo.coin), spend: cost => { playerInfo.coin -= cost } }
const tokenPurse = field => ({ balance: () => Number(resources[field]), spend: cost => { resources[field] -= cost } })
const exile = (rck, cost, currency, purse) => ({ rck, exile: true, count: "RCSC", lastRow: 19, cost, currency, ...purse })
const DETHRONES = [
    exile("C1", row => Number(row.c1Cost), "gloryCoins", coinPurse),
    { rck: "C2", exile: false, count: "RCHC", lastRow: 20, cost: row => Number(row.c2Cost), currency: "gloryRubies",
        balance: () => Number(playerInfo.rubies), spend: cost => { playerInfo.rubies -= cost } },
    exile("GTO", row => Number(row.costGoldToken), "gloryGoldTokens", tokenPurse("goldToken")),
    exile("STO", row => Number(row.costSilverToken), "glorySilverTokens", tokenPurse("silverToken")),
    exile("ST", row => Number(row.costSamuraiToken), "glorySamuraiTokens", tokenPurse("samuraiToken")),
    exile("KM", row => Number(row.costKhanMedal), "gloryKhanMedals", tokenPurse("khanMedal")),
    exile("KT", row => Number(row.costKhanTablet), "gloryKhanTablets", tokenPurse("khanTablet")),
]

/** A glory tool that isn't made for these camps, such as a Glory tower. */
const isBanner = info => Number(info.fameBonus) > 0 && !info.allowedToAttack

/** Whether the account has beginner protection in the kingdom, or peace protection. An unanswered check counts as protected. */
async function accountProtected(kingdomID) {
    const reply = waitForResult("uap", 1000 * 10, obj => obj.KID == kingdomID)
    await sendXT("uap", JSON.stringify({ KID: kingdomID }))
    try {
        const [protection] = await reply
        return Number(protection.NS) > 0 || (Number(protection.PMT) > 0 && PEACE_PROTECTS.includes(Number(protection.PMS)))
    } catch {
        return true
    }
}

const distance = (from, to) => (from.x - to.x) ** 2 + (from.y - to.y) ** 2
const totalOf = units => units.reduce((n, unit) => n + unit.amount, 0)
const firstWithAny = (...pools) => pools.find(pool => pool.some(unit => unit.amount > 0)) ?? []

/**
 * Farms one glory event while it runs. `event` is `{ eventID, areaType, difficultyIDs: [first, last] }`; the plugin's
 * settings and status go by the plugin file's name.
 */
function farmGlory(filename, { eventID, areaType, difficultyIDs: [firstDifficulty, lastDifficulty] }) {
    const plugin = path.basename(filename, ".js")
    const pluginOptions = botConfig.plugins[plugin] ?? {}
    const setting = key => pluginOptions[key] ?? DEFAULTS[key]
    const autofill = parseAutofill(pluginOptions)
    const reportStatus = statusReporter(filename)
    const memory = pluginMemory(filename)
    const army = readArmy(pluginOptions, reportStatus)
    if (!army)
        return
    const usableHere = info =>
        (!info.usageEventID || String(info.usageEventID).split(",").includes(String(eventID))) &&
        toolAllowedAt(info, { kingdom: kingdomID, areaType })
    // extraData[2] is the seconds until a beaten castle is back for the player, 0 when it is there (Lazy Lord; medium
    // confidence). Before, only 1 counted as closed.
    const openCamp = area => area?.type == areaType && area.extraData.length > 1 && !(Number(area.extraData[2]) > 0)

    /** @type {{ stopped: boolean, halted: Promise<void>, halt: () => void, endsAt: number, counts: object, spent: Record<string, number>, dethroneAllowed: boolean, keys: string[], glory: number, hits: number, considered: Set<string>, said: Set<string> }} */
    let run

    const stop = (target, state, reasonKey, params) => {
        if (target.stopped)
            return
        target.stopped = true
        target.halt()
        reportStatus(state, reasonKey, params)
    }
    const wait = (target, ms) => Promise.race([target.halted, new Promise(resolve => setTimeout(resolve, ms).unref?.())])

    const scoreTarget = () => Number(setting("scoreShutoff")) || Infinity
    // The game sends the same points twice after a hit, so a total is logged once.
    let loggedPoints
    xtHandler.on("pep", obj => {
        if (obj.EID != eventID)
            return
        const points = Number(obj.OP?.[0])
        if (points !== loggedPoints)
            console.log("gloryEventPoints", points)
        loggedPoints = points
        if (run && !run.stopped && points >= scoreTarget()) {
            console.log("gloryScoreReached", points)
            stop(run, "stopped", "statusScoreReached", { score: points })
        }
    })

    // The server's count is the truth: it also drops back on its own after a while.
    xtHandler.on("rce", obj => {
        if (!run || run.stopped)
            return
        for (const key of ["RCSC", "RCHC"])
            if (Number.isFinite(Number(obj?.[key])))
                run.counts[key] = Number(obj[key])
    })

    xtHandler.on("sne", keepOwner(obj => obj.MSG?.forEach(message => {
        const report = battleReportHeader(message)
        if (!run || run.stopped || report?.areaType != areaType || report.kingdomID != kingdomID)
            return
        countHit(run, report.messageID)
    })))

    /** Adds the glory of one battle report to the run's total. A report that can't be read costs the run nothing else. */
    async function countHit(target, messageID) {
        const log = await readBattleLog({ sendXT, waitForResult, playerInfo }, messageID)
        if (!log)
            return
        target.glory += log.glory
        target.hits++
        console.log("gloryHitGained", log.glory, " ", target.glory)
    }

    events.on("eventStop", eventInfo => {
        if (eventInfo.EID != eventID)
            return
        if (run) {
            run.stopped = true
            run.halt()
        }
        run = undefined
        reportStatus("waiting", "statusEventClosed")
    })

    events.on("eventStart", keepOwner(eventInfo => {
        if (eventInfo.EID != eventID)
            return
        let halt
        const current = run = {
            stopped: false, halted: new Promise(resolve => halt = resolve), halt,
            endsAt: Number(eventInfo.RS) > 0 ? Date.now() + Number(eventInfo.RS) * 1000 : Infinity,
            counts: { RCSC: Number(eventInfo.RCSC) || 0, RCHC: Number(eventInfo.RCHC) || 0 },
            spent: spentThisEvent(),
            dethroneAllowed: eventInfo.CRE == 1 && eventInfo.RCKS?.length > 0,
            keys: eventInfo.RCKS ?? [],
            glory: 0, hits: 0,
            considered: new Set(), said: new Set(),
        }
        farm(current, eventInfo).catch(e => {
            console.error(e)
            stop(current, "error", "statusAttacksStopped")
        })
    }))

    reportStatus("waiting", "statusEventClosed")

    /**
     * Picks the difficulty when the event has none yet. Returns false when it stopped the run instead. The game
     * answering that one is already picked means the player picked it, and the run plays on it.
     */
    async function chooseDifficulty(target, eventInfo) {
        const chosen = Number(eventInfo.EDID)
        if (chosen >= firstDifficulty && chosen <= lastDifficulty)
            return true
        const wanted = Number(setting("gloryDifficulty"))
        if (wanted == KEEP_DIFFICULTY) {
            if (chosen != -1)
                return true
            console.warn("gloryDifficultyNotSet")
            stop(target, "waiting", "statusGloryDifficultyNotSet")
            return false
        }

        const tiers = difficultyRows
            .filter(row => row.eventID == eventID && row.difficultyID >= firstDifficulty && row.difficultyID <= lastDifficulty)
            .sort((a, b) => a.difficultyTypeID - b.difficultyTypeID)
        const tier = wanted == 0 ? tiers.findLast(unlocked) : tiers.find(row => row.difficultyTypeID == wanted)
        if (!tier) {
            console.error("gloryDifficultyUnknown")
            stop(target, "error", "statusDifficultyUnknown")
            return false
        }
        const rent = rentCost(tier)
        if (rent > 0 && !(playerInfo.rubies >= rent)) {
            console.warn("gloryRentTooExpensive", rent)
            stop(target, "stopped", "statusRentTooExpensive", { cost: rent })
            return false
        }
        const reply = waitForResult("sede", 1000 * 10, undefined, [ALREADY_PICKED])
        await sendXT("sede", JSON.stringify({ EID: eventID, EDID: Number(tier.difficultyID), C2U: rent > 0 ? 1 : 0 }))
        const [, result] = await reply
        if (err[result] == ALREADY_PICKED)
            console.log("gloryDifficultyKept")
        else if (result == 0) {
            if (rent > 0)
                console.log("gloryRentDifficulty", rent)
            console.log("gloryDifficultyChosen", tier.difficultyTypeID)
        }
        return true
    }

    /** Asks for the event score; the `pep` handler above reads the reply. */
    async function readPoints() {
        const reply = waitForResult("pep", 1000 * 10, obj => obj.EID == eventID)
        await sendXT("pep", JSON.stringify({ EID: eventID }))
        await reply.catch(() => {})
    }

    const isProtected = () => accountProtected(kingdomID)

    /** Castle -> how often in a row it was not back, and until when it is left out. */
    const notBack = new Map()
    const keyOf = area => `${area.x}:${area.y}`
    const leftOut = area => (notBack.get(keyOf(area))?.until ?? 0) > Date.now()
    const underAttack = area => movements.some(movement => movement.kingdomID == kingdomID &&
        movement.targetAttack?.x == area.x && movement.targetAttack?.y == area.y && movement.owner?.ownerID == playerInfo.playerID)
    function leaveOut(area) {
        const times = (notBack.get(keyOf(area))?.times ?? 0) + 1
        notBack.set(keyOf(area), { times, until: Date.now() + NOT_BACK_WAITS_MS[Math.min(times, NOT_BACK_WAITS_MS.length) - 1] })
    }
    /**
     * The castle to attack now: the nearest open one that the player is not already attacking and that is not left
     * out, from a fresh look at the map. Before, the castles were found once per run and taken in turn.
     */
    async function nextCamp(castle, camps) {
        for (const rect of rectsAround(castle.areaInfo.x, castle.areaInfo.y, RESCAN_RADIUS)) {
            const { areaInfo = [] } = await ClientCommands.getAreaInfo(kingdomID, rect.x, rect.y, rect.w, rect.h)
            for (const area of areaInfo.filter(area => area.type == areaType)) {
                const known = camps.find(camp => keyOf(camp) == keyOf(area))
                if (known)
                    Object.assign(known, { extraData: area.extraData, timeSinceRequest: area.timeSinceRequest })
                else
                    camps.push(area)
            }
        }
        return camps.filter(camp => openCamp(camp) && !leftOut(camp) && !underAttack(camp))
            .sort((a, b) => distance(castle.areaInfo, a) - distance(castle.areaInfo, b))[0]
    }

    async function findCamps(castle) {
        const camps = (await areasAround(ClientCommands.getAreaInfo, kingdomID, castle.areaInfo, area => area.type == areaType)).filter(openCamp)
        if (camps.length == 0) {
            const { areaInfo } = await ClientCommands.getNextMapObject(areaType, kingdomID, INVASION_CAMP_OWNER)
            if (openCamp(areaInfo))
                camps.push(areaInfo)
        }
        return camps.sort((a, b) => distance(castle.areaInfo, a) - distance(castle.areaInfo, b))
    }

    /**
     * What this event's dethrones cost so far, by currency key. Kept across runs, or a restart would hand out the
     * event's cap again. The kept event is still the running one until its end time passes.
     */
    function spentThisEvent() {
        const kept = memory.get("dethroneSpent")
        return kept?.endsAt > Date.now() ? { ...kept.byCurrency } : {}
    }
    function addSpent(target, rck, cost) {
        target.spent[rck] = (target.spent[rck] ?? 0) + cost
        memory.set("dethroneSpent", { endsAt: target.endsAt, byCurrency: target.spent })
    }

    /** Logs why a dethrone isn't sent, once per run for the same `about` and reason. */
    function sayOnce(target, about, reason, ...line) {
        const id = `${about} ${reason}`
        if (!target.said.has(id))
            console.log(...line)
        target.said.add(id)
    }

    /** What the camp's dethrone would cost by one row of the setting, or `refusal`, the reason that row can't pay for it. */
    function dethroneOffer(target, { dethroneWay, dethroneMaxEach: each, dethroneMaxTotal: total, dethroneKeep: keep }) {
        const mode = DETHRONES[dethroneWay]
        if (mode.exile && !target.keys.includes(mode.rck))
            return { mode, refusal: ["gloryDethroneNotOffered", mode.rck] }
        const row = dethroneCosts[Math.min(target.counts[mode.count], mode.lastRow)]
        const cost = row ? mode.cost(row) : NaN
        const spent = (target.spent[mode.rck] ?? 0) + cost
        const refusal = !(cost > 0) ? ["gloryDethroneCostUnknown"]
            : cost > each ? ["gloryDethroneOverEach", cost]
            : spent > total ? ["gloryDethroneOverTotal", spent]
            : !(mode.balance() - cost >= keep) ? ["gloryDethroneReserve", cost]
            : undefined
        return { mode, cost, refusal }
    }

    /**
     * Dethrones a camp once, before an attack, with the first row of the setting that the event offers and whose limits
     * allow it. A camp no row can pay for is looked at again before its next attack, as the prices, the balances and the
     * settings change during an event.
     */
    async function maybeDethrone(target, camp) {
        const rows = readLegacy([dethroneOption], pluginOptions).dethrone ?? []
        const key = `${camp.x}:${camp.y}`
        if (rows.length == 0)
            return
        if (!target.dethroneAllowed)
            return sayOnce(target, "event", "off", "gloryDethroneEventOff")
        if (!(playerInfo.level >= DETHRONE_MIN_LEVEL))
            return sayOnce(target, "event", "level", "gloryDethroneLevelLow")
        if (camp.extraData[6] == 1 || target.considered.has(key))
            return
        // The client offers no dethrone while one of our armies is on its way to the camp.
        if (movements.some(m => m.kingdomID == kingdomID && m.targetAttack?.x == camp.x && m.targetAttack?.y == camp.y))
            return
        const offers = rows.map(row => dethroneOffer(target, row))
        const offer = offers.find(({ refusal }) => !refusal)
        if (!offer) {
            for (const { mode, refusal } of offers)
                sayOnce(target, `${key} ${mode.rck}`, refusal[0], "gloryDethroneRefused", key, ",", mode.currency, ": ", ...refusal)
            return
        }
        const { mode, cost } = offer
        target.considered.add(key)
        console.log("gloryDethroneCost", key, " ", cost, mode.currency)
        const request = { XPOS: camp.x, YPOS: camp.y, RCK: mode.rck }
        if (setting("dryRun")) {
            console.log("dryRunDethrone", JSON.stringify(request))
            return
        }
        // Counted before the reply, so a dethrone whose answer is lost still counts against the event's cap.
        addSpent(target, mode.rck, cost)
        const reply = waitForResult("rae", 1000 * 10)
        await sendXT("rae", JSON.stringify(request))
        const [, result] = await reply
        if (result != 0) {
            addSpent(target, mode.rck, -cost)
            console.warn("gloryDethroneFailed", err[result] ?? result)
            return
        }
        target.counts[mode.count]++
        mode.spend(cost)
        camp.extraData[6] = 1
    }

    const horse = () => HORSES[Number(setting("horse"))] ?? {}

    /**
     * Builds the `cra` for `camp` from the castle's units, taking what it sends out of `inventory`. With a spy
     * `report` (spyTarget), wave 1 is filled from it first.
     */
    function buildAttack(castle, camp, commander, inventory, report) {
        // The level read is unconfirmed: Lazy Lord uses a fixed 70 for these castles.
        const level = Number(camp.extraData[0])
        const effects = commander.getEffects(areaType)
        const template = TEMPLATES[Number(setting("waveTemplate"))] ?? TEMPLATES[0]
        // Under Autofill wave 1 keeps to the player's siege tools, and leaves the banners to the waves after them.
        const firstWave = report && spyWave(report, {
            inventory, level, effects, ranged: setting("spyWaveRanged") !== false,
            ...army.mode == "waves" ? {} : { moat: template.front.includes("moat"), lastResort: isBanner },
        })
        const maxTools = { flank: getTotalAmountToolsFlank(level, 0), front: getTotalAmountToolsFront(level) }
        if (army.mode == "waves") {
            const attackInfo = getAttackInfo(kingdomID, castle, camp, commander, level, undefined, horse(), effects.additionalWaves)
            fillFromPlan(attackInfo, firstWave ? withoutFirstWave(army.waves) : army.waves, inventory, {
                flankUnits: getAmountSoldiersFlank(level, effects.attackUnitAmountFlank), frontUnits: getAmountSoldiersFront(level, effects.attackUnitAmountFront),
                flankTools: maxTools.flank, frontTools: maxTools.front,
                courtyard: courtyardRoom(level, effects),
            }, { kingdom: kingdomID, areaType })
            firstWave?.place(attackInfo)
            return { attackInfo, level }
        }
        const units = inventory.filter(unit => unit.amount > 0 && usableHere(unit.unitInfo))
        const soldierWanted = SOLDIERS[Number(setting("soldiers"))]
        const isSoldier = info => ["melee", "ranged"].includes(info.role) && info.fightType == 0 && !info.beefSupply && info.wodID != 277 && soldierWanted(info)
        const meleeTroops = units.filter(unit => isSoldier(unit.unitInfo) && unit.unitInfo.role == "melee")
        const rangedTroops = units.filter(unit => isSoldier(unit.unitInfo) && unit.unitInfo.role == "ranged")
        orderUnits(meleeTroops, autofill.unitOrder)
        orderUnits(rangedTroops, autofill.unitOrder)

        let budget = totalOf(meleeTroops) + totalOf(rangedTroops) - Number(setting("minTroopsHome"))
        if (budget < MIN_TROOPS)
            throw "NO_MORE_TROOPS"

        // Tools made for these camps go first, then the weakest of the rest.
        const siege = Object.fromEntries(Object.entries(SIEGE_BONUS).map(([role, field]) => [role, units
            .filter(unit => unit.unitInfo.typ == "Attack" && unit.unitInfo.toolCategory && !unit.unitInfo.khanTabletBooster && Number(unit.unitInfo[field]) > 0)
            .sort((a, b) => Number(!!b.unitInfo.allowedToAttack) - Number(!!a.unitInfo.allowedToAttack) || a.unitInfo[field] - b.unitInfo[field])]))

        const supportTools = setting("supportTools")
            .map(wodID => inventory.find(unit => unit.unitInfo.wodID == wodID && unit.amount > 0))
            .filter(Boolean).slice(0, 3)
        supportTools.forEach(unit => unit.amount--)

        const attackInfo = getAttackInfo(kingdomID, castle, camp, commander, level, undefined, horse(),
            effects.additionalWaves, { supportTools: supportTools.map(unit => unit.unitInfo.wodID) })
        const toolWaves = Number(setting("toolWaves"))

        const fillSiege = (slots, roles, room) => slots.forEach((slot, i) =>
            room -= assignUnit(slot, siege[roles[i]], Math.ceil(room / (slots.length - i))))
        const fillSoldiers = (slots, pools, room) => slots.forEach(slot => {
            const sent = assignUnit(slot, firstWithAny(...pools), Math.min(room, budget))
            room -= sent
            budget -= sent
        })

        attackInfo.A.forEach((wave, i) => {
            if (i < toolWaves) {
                fillSiege(wave.L.T, template.flank, maxTools.flank)
                fillSiege(wave.R.T, template.flank, maxTools.flank)
                fillSiege(wave.M.T, template.front, maxTools.front)
            }
            const flank = getAmountSoldiersFlank(level, effects.attackUnitAmountFlank)
            fillSoldiers(wave.L.U, [meleeTroops, rangedTroops], flank)
            fillSoldiers(wave.R.U, [meleeTroops, rangedTroops], flank)
            fillSoldiers(wave.M.U, [rangedTroops, meleeTroops], getAmountSoldiersFront(level, effects.attackUnitAmountFront))
        })

        const banners = fillEventTools(attackInfo.A.slice(toolWaves), units, {
            maxTools,
            maxPerAttack: Number(setting("bannersPerAttack")) || Infinity,
            order: BANNER_ORDERS[Number(setting("bannerOrder"))] ?? "lowest",
            list: setting("bannerList")?.length ? setting("bannerList") : undefined,
        })
        console.log("gloryBannersUsed", banners)

        if (setting("courtyardWave")) {
            let room = courtyardRoom(level, effects)
            attackInfo.RW.forEach((slot, i) => {
                const sent = assignUnit(slot, i & 1 ? firstWithAny(meleeTroops, rangedTroops) : firstWithAny(rangedTroops, meleeTroops),
                    Math.min(Math.ceil(room / (attackInfo.RW.length - i)), budget))
                room -= sent
                budget -= sent
            })
        }
        firstWave?.place(attackInfo)
        return { attackInfo, level }
    }

    /** Waits out the account's protection unless the player allowed attacking under it. Returns false once the run stopped. */
    async function waitOutProtection(target) {
        if (setting("attackUnderProtection"))
            return true
        while (!target.stopped && await isProtected()) {
            console.warn("gloryProtected")
            reportStatus("waiting", "statusProtected")
            await wait(target, PROTECTION_RETRY_MS)
        }
        return !target.stopped
    }

    const pastStopTime = target => Date.now() >= target.endsAt - Number(setting("stopMinutesBefore")) * 60 * 1000

    async function farm(target, eventInfo) {
        // presetsListed reports why it can't send, so the run ends without a status of its own.
        if (!await presetsListed(army, reportStatus)) {
            target.stopped = true
            target.halt()
            return
        }
        if (!await chooseDifficulty(target, eventInfo))
            return
        await readPoints()
        if (target.stopped || !await waitOutProtection(target))
            return

        const castle = castles.find(c => c.kingdomID == kingdomID && c.areaInfo.type == AreaType.mainCastle)
        let camps = await findCamps(castle)
        while (camps.length == 0 && !target.stopped) {
            console.warn("gloryNoCamps")
            reportStatus("waiting", "statusNoCamps")
            await wait(target, NO_CAMPS_RETRY_MS)
            camps = await findCamps(castle)
        }
        while (!target.stopped) {
            reportStatus("running")
            const commander = await waitForCommanderAvailable(setting("commanderWhiteList"), undefined, undefined, filename)
            if (target.stopped || pastStopTime(target)) {
                freeCommander(commander.lordID)
                if (!target.stopped) {
                    console.log("gloryStopBeforeEnd")
                    stop(target, "stopped", "statusStopBeforeEnd", { minutes: Number(setting("stopMinutesBefore")) })
                }
                break
            }
            let camp
            try {
                const sent = await waitToAttack(async turn => {
                    refuseLockedCastle(castle)
                    camp = await nextCamp(castle, camps)
                    if (!camp)
                        return
                    console.log("gloryTargetFound", `${camp.x}:${camp.y}`)
                    refuseLockedCastle(castle, camp)
                    await maybeDethrone(target, camp)
                    const dryRun = Boolean(setting("dryRun"))
                    let lord = await openAttackScreen(castle, camp, kingdomID, commander, { dryRun })
                    if (!openCamp(camp))
                        return
                    let report
                    if (setting("spyWaveOne")) {
                        ({ lord, report } = await spyTarget(turn, { castle, areaInfo: camp, kingdomID, commander, horse: horse(), dryRun }))
                        if (!openCamp(camp))
                            return
                    }
                    const inventory = dryRun ? castle.unitInventory.map(unit => ({ ...unit })) : castle.unitInventory
                    const { attackInfo, level } = buildAttack(castle, camp, lord, inventory, report)
                    return await sendAttack(attackInfo, kingdomID, camp.x, camp.y, { level, extraData: camp.extraData, dryRun, deleteReports: Boolean(setting("deleteReports")) })
                }, filename)
                if (!sent) {
                    freeCommander(commander.lordID)
                    await wait(target, NO_TARGET_RETRY_MS)
                    continue
                }
                if (sent.dryRun) {
                    freeCommander(commander.lordID)
                    continue
                }
                notBack.delete(keyOf(camp))
                console.info("gloryAttackSent", `${sent.AAM.M.TA[1]}:${sent.AAM.M.TA[2]}`, " ",
                    pretty(Math.round(1000000000 * Math.abs(Math.max(0, sent.AAM.M.TT - sent.AAM.M.PT))), "s"), "tillImpactAttack")
            } catch (e) {
                e == "LORD_IS_USED" ? commanderRefused(commander.lordID) : freeCommander(commander.lordID)
                if (camp && NOT_BACK.includes(e)) {
                    leaveOut(camp)
                    console.debug("gloryNotBackYet", `${camp.x}:${camp.y}`, e)
                    continue
                }
                switch (e) {
                    case "NO_MORE_TROOPS":
                        await Promise.race([target.halted, waitForCastleTroops(castle, filename, army.waves)])
                        break
                    case "CASTLE_LOCKED":
                        await Promise.race([target.halted, waitForCastleUnlock(castle, filename)])
                        break
                    case "LORD_IS_USED":
                        break
                    case "COOLING_DOWN":
                    case "TIMED_OUT":
                    case "MISSING_UNITS":
                    case "LORD_TAKEN":
                    case "CANT_START_NEW_ARMIES":
                        console.warn(e)
                        break
                    case "ATTACK_LIMIT_REACHED":
                        reportStatus("waiting", "statusDailyLimitWaiting")
                        await wait(target, ATTACK_LIMIT_RETRY_MS)
                        break
                    case "NO_SPY_REPORT":
                        reportStatus("waiting", "statusSpyNoReport", { minutes: NO_SPY_REPORT_WAIT_MS / 60_000 })
                        await wait(target, NO_SPY_REPORT_WAIT_MS)
                        break
                    case "NOT_ENOUGH_TOOLS":
                        stop(target, "error", "statusSpyToolsShort")
                        break
                    default:
                        console.error(e)
                        stop(target, "error", "statusAttacksStopped")
                }
            }
        }
    }
}

module.exports = (filename, event) => runAs(filename, () => farmGlory(filename, event))
module.exports.accountProtected = accountProtected
