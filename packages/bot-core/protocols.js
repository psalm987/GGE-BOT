const { parentPort } = require("node:worker_threads")
const EventEmitter = require("node:events")
const NodeCache = require("node-cache")
const { spiralCoordinates } = require("./mapScan.js")
const { buildReadBack } = require("./readBack.js")
const { watchDefence, lastDefence } = require("./defenceRead.js")
const { watchCastleList } = require("./castleListRead.js")
const { khanRage } = require("./khanRage.js")
const bladeMovements = require("./bladeMovements.js")
const { RateLimiter } = require("limiter")
const { keepOwner } = require("./requestOwner.js")
const { waitForResult, sendXT, xtHandler, events, status, playerInfo } = require("./ggeBot.js")
const currencies = require("./paths.js").loadItem("currencies")
const ActionType = require("./actions.json")
const units = require("./paths.js").loadItem("units")
const effects = require("./paths.js").loadItem("effects")
const effectTypes = require("./paths.js").loadItem("effecttypes")
const effectCaps = require("./paths.js").loadItem("effectCaps")
const generalSkills = require("./paths.js").loadItem("generalSkills")
const relicEffects = require("./paths.js").loadItem("relicEffects")
const equipmentEffects = require("./paths.js").loadItem("equipment_effects")
const gems = require("./paths.js").loadItem("gems")
const equipmentSets = require("./paths.js").loadItem("equipment_sets")

const myCache = new NodeCache({useClones : false})

let generals = []

xtHandler.on("gie", obj => generals = obj.G ?? generals)

const { AreaType } = require("./areaTypes.js")
const seenPlaces = require("./seenPlaces.js").createSeenPlaces()
const HighscoreType = Object.freeze({
    honour: 5
})

// xtHandler.on("earlyLoad", () => sendXT("sce", "{}"))

const map = {}
const registry = new FinalizationRegistry(key => delete map[key])
/**
 * @param {GAAAreaInfo} AI 
 * @param {Number} kingdomID 
 * @param {Boolean} shouldEmit
 */
const MapObject = (AI, kingdomID) => {
    if(kingdomID == undefined)
        return AI
    
    const key = `${kingdomID}_${AI.x}_${AI.y}`
    /** @type {GAAAreaInfo} */
    const obj = map[key]?.deref()
    if(!obj) {
        map[key] = new WeakRef(AI)
        registry.register(AI, key)
        return AI
    }

    Object.assign(obj, AI)
    
    return obj
}


const KingdomSkipType = Object.freeze({
    sendResource: 2,
    sendTroops: 1,

    1: "sendTroops",
    2: "sendResource"
});
const KingdomID = Object.freeze({
    greatEmpire: 0,
    burningSands: 1,
    everWinterGlacier: 2,
    firePeaks: 3,
    stormIslands: 4,
    berimond: 10,

    0: "Great Empire",
    1: "Burning Sands",
    2: "EverWinter Glacier",
    3: "Fire Peaks",
    4: "Storm Islands",
    10: "Berimond"
});

const OwnedCastlePositionList = o =>
    ({ kingdomID: o[0], id: o[1], X: o[2], Y: o[3], type: o[4] })

const Crest = o => ({
    backgroundType: Number(o.BGT),
    backgroundColor1: Number(o.BGC1),
    backgroundColor2: Number(o.BGC2),
    symbolPositionType: Number(o.SPT),
    symbolType: Number(o.S1),
    symbolColor1: Number(o.SC1),
    symbolType: Number(o.S2),
    symbolColor2: Number(o.SC2),
    isSet: Boolean(o.IS)
})
const AllianceCrest = o => (o ? {
    layoutID: Number(o.ACCA ? o.ACCA.ACLI : o.ACFB?.ACLI),
    colorID: Array.from(o.ACCA ? o.ACCA.ACCS : o.ACFB?.ACCS).map(Number)
} : undefined)
class GAAAreaInfo {
    constructor(o) {
        // A movement with no map position, such as a Blade Coast island attack (per Lazy Lord), is an empty place.
        o ??= []
        this.type = Number(o[0])
        this.x = Number(o[1])
        this.y = Number(o[2])
        this.extraData = Array.from(o).toSpliced(0, 3)
        this.timeSinceRequest = Number(Date.now())
    }
}
const FactionData = o => ({
    mainCampID: Number(o.MC),
    factionID: Number(o.FID),
    factionTitleID: Number(o.TID),
    remainingNoobTime: Number(o.NS),
    protectionStatus: Number(o.PMS),
    protectionTime: Number(o.PMT),
    specialCampID: Number(o.SPC)
})

const ServerUserAttackProtection = o => ({
    kingdomID: Number(o?.KID),
    remainingNoobTime: Number(o?.NS),
    factionProtectionStatus: Number(o?.PMS),
    factionProtectionEndTime: Number(o?.PMT)
})

class OwnerInfo {
    constructor(o) {
        this.ownerID = Number(o.OID)
        this.isDummy = Boolean(o.DUM)
        this.name = String(o.N)
        this.crest = o.E ? Crest(o.E) : undefined
        this.level = Number(o.L + o.LL)
        this.honour = Number(o.H)
        this.achievementPoints = Number(o.AVP)
        this.gloryPoints = Number(o.CF)
        this.highestGloryPoints = Number(o.HF)
        this.titlePrefix = Number(o.PRE)
        this.titleSuffix = Number(o.SUF)
        this.TOPX = Number(o.TOPX)
        this.mightPoints = Number(o.MP)
        this.isRuin = Boolean(o.R)
        this.allianceID = Number(o.AID)
        this.allianceRank = Number(o.AR)
        this.allianceName = String(o.AN)
        this.allianceEmblem = AllianceCrest(o.aee)
        this.remainingPeaceTime = Number(o.RPT)
        this.castlePositionList = o.AP ? Array.from(o.AP).map(OwnedCastlePositionList) : undefined
        this.villagePositionList = o.VP ? Array.from(o.VP).map(OwnedCastlePositionList) : undefined
        this.isSearchingForAlliance = Boolean(o.SA)
        this.hasPremiumFlag = Boolean(o.PF)
        this.remainingRelocationTime = Number(o.RRD)
        this.islandTitleID = Number(o.TI)
        this.remainingNoobTime = Number(o.RNP)
        this.factionID = o.FN ? FactionData(o.FN) : undefined
    }
}

class ServerGetAreaInfo {
    constructor(o) {
        this.kingdomID = Number(o?.KID)
        this.userAttackProtection = ServerUserAttackProtection(o?.uap)
        this.ownerInfo = o?.OI ? Array.from(o?.OI).map(o => new OwnerInfo(o)) : undefined
        this.areaInfo = o?.AI ? Array.from(o?.AI).map(o => MapObject(new GAAAreaInfo(o), this.kingdomID)) : undefined
        this.result = Number(o.result)
    }
}
/**
 * A line of tasks that run one after another: each starts once the one before it is answered or has failed.
 * For requests whose reply names no request, so that with two in flight one could take the other's reply,
 * a refusal above all.
 * @returns {<T>(task: () => Promise<T>) => Promise<T>}
 */
const oneAtATime = () => {
    let last = Promise.resolve()
    return task => {
        const mine = keepOwner(task)
        const run = last.then(mine, mine)
        last = run.catch(() => undefined)
        return run
    }
}
/** Map looks (`ssi`). Lazy Lord saw two Berimond tower looks swap a refusal. */
const lookTurn = oneAtATime()
/** Shop buys (`sbp`, and `gbc` opening the shop). The reply names no purchase. */
const shopTurn = oneAtATime()
/** Goods transfers between kingdoms (`kgt`). */
const goodsTransferTurn = oneAtATime()
/** Market carts (`crm`). The way back of other carts comes in as `crm` too, and a refusal names no castle. */
const cartTurn = oneAtATime()
/** Troop transfers between kingdoms (`kut`). Lazy Lord saw a refill take another transfer's TOO_MUCH_UNITS. */
const troopTransferTurn = oneAtATime()
/** Skips on a transfer between kingdoms (`msk`). */
const kingdomSkipTurn = oneAtATime()
/** Camp skips (`msd`). An error reply may not name its camp. */
const campSkipTurn = oneAtATime()

/**
 * @param {Number} x
 * @param {Number} y
 * @param {Number} kingdomID
 */
function clientPreSpyInfo(x, y, kingdomID, useCache) {
    return lookTurn(() => lookAtSpot(x, y, kingdomID, useCache))
}
async function lookAtSpot(x, y, kingdomID, useCache) {
    useCache ??= true
    /** @type {GAAAreaInfo} */
    const cachedMapData = map[`${kingdomID}_${x}_${y}`]?.deref()
    if(useCache && cachedMapData && (Date.now() - cachedMapData.timeSinceRequest) <= 1000 * 10) {
        console.debug("Using cached results")
        return {areaInfo: cachedMapData, result: 0}
    }

    await sendXT("ssi", JSON.stringify({ TX: x, TY: y, KID: kingdomID }))
    const [obj, result] = await waitForResult("ssi", 1000 * 10, (obj, result) =>
        result != 0 ||
        obj?.gaa?.KID == kingdomID &&
        obj?.TX == x &&
        obj?.TY == y,
        // An empty spot, such as a camp that is gone: every caller handles it.
        ["INVALID_POSITION"])

    if (result != 0)
        return { result }

    return { areaInfo: new ServerGetAreaInfo(obj.gaa, result).areaInfo[0], result: 0 }
}
function clientSkipTarget(type, x, y, kingdomID, skip) {
    return campSkipTurn(() => sendSkip(type, x, y, kingdomID, skip))
}
async function sendSkip(type, x, y, kingdomID, skip) {
    await sendXT("msd", JSON.stringify({ X: x, Y: y, MID: -1, NID: -1, MST: skip, KID: `${kingdomID}` }))
    let [obj, result] = await waitForResult("msd", 7000, (obj, result) => result != 0 ||
        obj.AI?.[0] == type && obj.AI?.[1] == x && obj.AI?.[2] == y)

    if (result != 0)
        return { result }
    
    return { areaInfo: MapObject(new GAAAreaInfo(obj.AI), kingdomID), result: 0 }
}
/**
 * `NID` names the camp owner. -801 finds alliance nomad camps and -701 Foreign Lords and Bloodcrow camps. No camp found
 * (NO_WORLDMAPOBJECT_FOUND) is not logged here: each caller says so in its own words.
 */
async function clientGetNextMapObject(type, kingdomID, NID = -801) {
    await sendXT("fnm", JSON.stringify({ T: type, KID: kingdomID, LMIN: -1, LMAX: -1, NID }))
    
    const [obj, result] = (await waitForResult("fnm", 8500, (obj, result) => {
        if (result != 0)
            return true

        if (obj.gaa.KID != kingdomID)
            return false

        if (obj.gaa.AI[0][0] != type)
            return false

        return true
    }, ["NO_WORLDMAPOBJECT_FOUND"]))

    if (result != 0)
        return { result }
    
    return { areaInfo: new ServerGetAreaInfo(obj.gaa, result).areaInfo[0], result: 0 }
}

const limiter = new RateLimiter({ tokensPerInterval: 5, interval: "second" })
/**
 * @type { CastleInfo }
 */
let currentCastle = undefined
/**
 * 
 * @param {Number} kingdomID 
 * @param {Number} fromX 
 * @param {Number} fromY 
 * @param {Number} toX 
 * @param {Number} toY 
 * @returns {Promise<import("./protocols.js").ClassTypes.ServerGetAreaInfo>}
 */
async function getAreaInfo(kingdomID, fromX, fromY, toX, toY, useCache, acceptEmpty = false) {
    useCache ??= true
    const key = `${kingdomID}_${fromX}_${fromY}_${toX}_${toY}`
    let response = myCache.get(key)
    require("./metrics.js").count("bot_gaa_cache_total", { result: response && useCache ? "hit" : "miss" })

    if(!response || !useCache) {
        const look = keepOwner(() => setCastle(undefined, () =>
            sendXT("gaa", JSON.stringify({
                KID: Number(kingdomID),
                AX1: Number(fromX),
                AY1: Number(fromY),
                AX2: Number(toX),
                AY2: Number(toY)
            }))))
        await limiter.removeTokens(1).then(look)
        const [o, result] = await waitForResult("gaa", 1000 * 10, (obj, result) => {
            if (Number(result) != 0)
                return true

            if (obj.KID != kingdomID)
                return false

            let ai = obj.AI[0]
            if (ai == undefined)
                return acceptEmpty

            let x = ai[1]
            let y = ai[2]

            let startX = fromX < toX ? fromX : toX
            let startY = fromY < toY ? fromY : toY
            let endX = fromX >= toX ? fromX : toX
            let endY = fromY >= toY ? fromY : toY

            if (x < startX || x > endX ||
                y < startY || y > endY)
                return false

            return true

        })
        o.result = result
        response = new ServerGetAreaInfo(o)
        if (response.result == 0)
            myCache.set(key, response, 60)
    }
    return response
}

const StormInfo = e => ({
    currentAllianceStormRank: Number(e.AR),
    isStormKing: Boolean(e.KA),
    allianceEnteredStorm: Boolean(e.AE),
    currentPlayerStormRank: Number(e.IR),
    playerAquaPoints: Number(e.AP),
    result: Number(e.result)
})
const clientGetStormIslandInfo = () => lookTurn(async () => {
    await sendXT("ssi", JSON.stringify({}))

    const [obj, result] = await waitForResult("ssi", 1000 * 10)

    return StormInfo({ ...obj, result: result })
})

const GetProductionData = e => ({
    FoodConsumptionRate: Number(e.DFC) / 10,
    MeadConsumptionRate: Number(e.DMEADC) / 10,
    BeefConsumptionRate: Number(e.DBEEFC) / 10,
    deltaWood: Number(e.DW / 10),
    deltaStone: Number(e.DS / 10),
    deltaFood: Number(e.DF / 10),
    deltaCoal: Number(e.DC / 10),
    deltaOil: Number(e.DO / 10),
    deltaGlass: Number(e.DG / 10),
    deltaAqua: Number(e.DA / 10),
    deltaIron: Number(e.DI / 10),
    deltaHoney: Number(e.DHONEY / 10),
    deltaMead: Number(e.DMEAD / 10),
    deltaBeef: Number(e.DBEEF / 10),

    sickness: Number(e.S), //Old burnt building alternative? Might be connected to riot

    boostWood: Number(e.WM / 100),
    boostStone: Number(e.SM / 100),
    boostFood: Number(e.FM / 100),
    boostCoal: Number(e.CM / 100),
    boostoil: Number(e.OM / 100),
    boostGlass: Number(e.GM / 100),
    boostAqua: Number(e.AM / 100),
    boostIron: Number(e.IM / 100),
    boostHoney: Number(e.HONEYM / 100),
    boostMead: Number(e.MEADM / 100),
    boostBeef: Number(e.BEEFM / 100),

    metroBoost: Number(e.MP ? e.MP : 0),

    foodConsumptionReductionPercentage: Number(e.FCR / 100),
    meadConsumptionReductionPercentage: Number(e.MEADCR / 100),
    beefConsumptionReductionPercentage: Number(e.BEEFCR / 100),

    maxAmountFood: Number(e.MRF),
    maxAmountStone: Number(e.MRS),
    maxAmountWood: Number(e.MRW),
    maxAmountCoal: Number(e.MRC),
    maxAmountIron: Number(e.MRI),
    maxAmountOil: Number(e.MRO),
    maxAmountGlass: Number(e.MRG),
    maxAmountMead: Number(e.MRMEAD),
    maxAmountHoney: Number(e.MRHONEY),
    maxAmountBeef: Number(e.MRBEEF),
    maxAmountAqua: Number(e.MRA),

    safeFood: Number(e.SAFE_F),
    safeStone: Number(e.SAFE_S),
    safeWood: Number(e.SAFE_W),
    safeCoal: Number(e.SAFE_C),
    safeIron: Number(e.SAFE_I),
    safeOil: Number(e.SAFE_O),
    safeGlass: Number(e.SAFE_G),
    safeMead: Number(e.SAFE_MEAD),
    safeHoney: Number(e.SAFE_HONEY),
    safeBeef: Number(e.SAFE_BEEF),
    safeAqua: Number(e.SAFE_A),

    population: Number(e.P),
    decorationPoints: Number(e.NDP),
    decorationPointsReduction: Number(e.R),
    guardCount: Number(e.GRD),
    soldierProductionSpeed: Number(e.RS1),
    offensiveToolProductionSpeed: Number(e.RS2),
    defensiveToolProductionSpeed: Number(e.RS3),
    hospitalProductionSpeed: Number(e.RSH),
    buildSpeedBoost: Number(e.BDB) / 100, //Could be an issue float point integer
    //Beri or other sea event
    maxUnitStorage: Number(e.US),
    hasRoyalCaptialBuff: Boolean(e.RCP),
    maxAuxilariesTroops: Number(e.AUS),
    morality: Number(e.M),
    factionBuff: Number(e.RFPPA)
})

const Unit = e => ({
    unitInfo: units.find(a => a.wodID == e[0]),
    amount: Number(e[1])
})
class UnitInventory { 
    constructor(e) {
    if(e.I) this.unitInventory = Array.from(e.I).map(Unit)
    if(e.SHI) this.strongHoldInventory = Array.from(e.SHI ?? []).map(Unit)
    if(e.HI) this.hospitalInventory = Array.from(e.HI ?? []).map(Unit)
    if(e.TU) this.travelingUnits = Array.from(e.TU ?? []).map(Unit)
    }
}
class UnlockInfo {
    constructor(e) {
        this.kingdomID = Number(e.KID)
        this.isUnlocked = Boolean(e.U)
        this.hasContor = Boolean(e.C)
        this.slumLevel = Number(e.SL)
        this.kingdomResource = Number(e.KRS) //Probs relating to storm
        this.eventRewardsEndID = Number(e.CRS) //Probs relating to storm rewards
    }
}
/** `remainingTime` is the seconds left at `seenAt`, when the game sent it; it never counts down. */
const ResourceTransfer = e => ({
    seenAt: Date.now(),
    remainingTime: Number(e?.RS),
    resources : e?.G ? new Resources(Object.fromEntries(e.G)) : new Resources()
})
/** `remainingTime` is the seconds left at `seenAt`, when the game sent it; it never counts down. */
const TroopTransfer = e => ({
    seenAt: Date.now(),
    remainingTime: Number(e.RS),
    units: Array.from(e.I ?? []).map(Unit)
})
const KingdomInfo = e => ({ //KPI
    unlockInfo: Array.from(e.UL ?? []).map(e => new UnlockInfo(e)),
    resourceTransferList: Array.from(e.RT ?? []).map(ResourceTransfer),
    troopTransferList: Array.from(e.UT ?? []).map(TroopTransfer),
    result: Number(0)
})

const clientSkipResourceTransfer = (skipType, kingdomID, kingdomSkipType) => kingdomSkipTurn(async () => {
    await sendXT("msk", JSON.stringify({ MST: skipType, KID: `${kingdomID}`, TT: `${kingdomSkipType}` }))
    const [, result] = await waitForResult("msk", 1000 * 10)
    return result
})

const clientKingdomUnitTransfer = (sourceAreaID, sourceKingdomID, targetKingdomID, resources) => goodsTransferTurn(async () => {
    await sendXT("kgt", JSON.stringify({ SCID: sourceAreaID, SKID: sourceKingdomID, TKID: targetKingdomID, G: resources }))
    const [, result] = await waitForResult("kgt", 1000 * 10)
    return result
})

/**
 * Sends `goods` (`[[code, amount]]`, such as `[["W", 500]]`) from `castle` by market cart to the castle at `x`:`y`,
 * riding horse `horse` or -1 for none. Joins the castle first, as the client sends from the castle's market. Resolves
 * to `{ result }`, and on 0 also the carts it took and the seconds to get there. The reply's `A` is the trip out; the
 * way back of earlier carts also comes as `crm`, so ours is the one leaving this castle (Lazy Lord's sendResources.js).
 */
const clientSendCarts = (castle, x, y, horse, goods) => cartTurn(() => setCastle(castle, async () => {
    await sendXT("crm", JSON.stringify({ KID: castle.kingdomID, SID: castle.id, TX: x, TY: y, HBW: horse, PTT: 0, SD: 0, G: goods }))
    const [obj, result] = await waitForResult("crm", 1000 * 10, (obj, result) =>
        result != 0 || (Number(obj?.A?.M?.D) != 1 && Number(obj?.A?.M?.SA?.[3]) == castle.id))
    return result != 0 ? { result } : { result, carts: Number(obj.A.MM?.C), seconds: Number(obj.A.M.TT) }
}))

/**
 * Moves troops from a castle to another kingdom: `units` is `[[wodID, amount]]`. Resolves to the result code, which
 * the caller handles: a load the game says has no troops doesn't stop the bot.
 * The shape was captured live (docs/protocol/berimond-kingdom.md).
 */
const clientKingdomTroopTransfer = (sourceAreaID, sourceKingdomID, targetKingdomID, units) => troopTransferTurn(async () => {
    await sendXT("kut", JSON.stringify({ SCID: sourceAreaID, SKID: sourceKingdomID, TKID: targetKingdomID, CID: -1, A: units }))
    const [, result] = await waitForResult("kut", 1000 * 10, undefined, ["MOVEMENT_HAS_NO_UNITS"], true)
    return result
})
const SubActiveQuests = e => ({
    playerID: Number(e.PID),
    playerName: String(e.PN),
    questID: Number(e.QID),
    questList: Array.from(e.QL),
    timeLeft: Number(e.RS)
})

const ActiveQuests = e => ({
    activeParticipants: Number(e.APC),
    activeQuests: Array.from(e.AQS).map(SubActiveQuests),
    result: Number(e.result)
})

const clientActiveQuestList = async () => {
    await sendXT("aqs", JSON.stringify({"EID":129}))

    const [obj, result] = await waitForResult("aqs", 1000 * 10)

    return ActiveQuests({ ...obj, result: result })
}

let _activeEventList = {}

let loaded = false
let hasStarted = new Promise(r => events.on("load", () => {
    loaded = true
    r()
}))

/**
 * Takes in an event list. The list is kept first, so eventStart and eventStop handlers see the event running only
 * between the two. eventStart's second argument says `atLogin`: the event is in a list that came before `load`, or in
 * the first list taken, so the bot found it running rather than saw it begin.
 */
async function setEvent(obj, result, cameBeforeLoad) {
    if(result != 0)
        return

    await hasStarted

    const atLogin = cameBeforeLoad || !_activeEventList.E
    const before = _activeEventList.E ?? []
    const list = Array.from(obj.E ?? [])
    Object.assign(_activeEventList, { ...obj, E: list, result })
    scheduleEventEnds(list)

    for (const e of list.filter(e => !before.some(a => a.EID == e.EID))) {
        console.debug(`Event ${e.EID} has started`)
        events.emit("eventStart", e, { atLogin })
    }
    for (const e of before.filter(e => !list.some(a => a.EID == e.EID))) {
        console.debug(`Event ${e.EID} has stopped`)
        events.emit("eventStop", e)
    }
}

/**
 * A backstop for an event that ends while the bot is connected and no new list comes: an event counts as stopped
 * 30 s after its end time (`RS`, seconds left), with `byEndTime` set. A later list that still has it starts it again.
 * An end beyond what a timer holds (about 24 days) is left to the next list. After Lazy Lord (medium).
 */
const EVENT_END_GRACE_MS = 30 * 1000
const MAX_TIMER_MS = 2 ** 31 - 1
const eventEndTimers = new Map()
function scheduleEventEnds(list) {
    for (const timer of eventEndTimers.values())
        clearTimeout(timer)
    eventEndTimers.clear()
    for (const e of list) {
        const ms = Number(e.RS) * 1000 + EVENT_END_GRACE_MS
        if (!(Number(e.RS) > 0) || ms > MAX_TIMER_MS)
            continue
        const timer = setTimeout(() => {
            eventEndTimers.delete(e.EID)
            const index = _activeEventList.E.findIndex(a => a.EID == e.EID)
            if (index == -1)
                return
            const [ended] = _activeEventList.E.splice(index, 1)
            console.debug(`Event ${e.EID} has reached its end time`)
            events.emit("eventStop", { ...ended, byEndTime: true })
        }, ms)
        timer.unref?.()
        eventEndTimers.set(e.EID, timer)
    }
}

/** The running event with this id as the latest `sei` listed it, or undefined. */
const activeEvent = eventID => _activeEventList.E?.find(e => e.EID == eventID)

// Event lists are taken in one at a time, in the order they came, so an older list can never finish after a newer one
// and stop the events only the newer one has (Lazy Lord saw this at login).
let eventLists = Promise.resolve()
const queueEventList = (obj, result) => {
    const cameBeforeLoad = !loaded
    eventLists = eventLists.then(() => setEvent(obj, result, cameBeforeLoad)).catch(e => console.debug("eventListFailed", String(e?.message ?? e)))
    return eventLists
}
xtHandler.on("fjf", (obj, result) => queueEventList(obj.sei, result))
xtHandler.on("sei", queueEventList)

const { parseCastleLayout } = require("./castleLayout.js")
const BuildingInfo = o => ({
    wodID: Number(o[0]),
    ownerID: Number(o[1]),
    x: Number(o[2]),
    y: Number(o[3]),
    rotation : Number(o[4]),
    buildTime : Number(o[5]),
    buildingState: Number(o[6]),
    hitPoints : Number(o[7]),
    constructionBoost : Number(o[8]) / 100,
    efficiency: Number(o[9]),
    damageType: Number(o[10]),
    extraData : Array.from(o).toSpliced(0, 11)
})

class CastleAreaInfo extends EventEmitter {
    constructor(e, kingdomID) {
        super()
        this.areaInfo = MapObject(new GAAAreaInfo(e.AI), kingdomID)
        this.id = Number(this.areaInfo.extraData[0])
        this.abandonOutpostTime = Number(e.AOT)
        this.abandonOutpostTimeCooldown = Number(e.TA)
        this.kingdomID = kingdomID
    }
}
class ConstructionItem {
    constructor(e) {
        this.ownerID = e.OID
        this.constructionItemSlot = Array.from(e.CIL).map(e => ({ constructionItemID : e.CID }))
    }
}
class CastleResourceInfo extends EventEmitter {
    constructor(e, kingdomID) {
        super()
        this.kingdomID = Number(kingdomID)
        this.id = Number(e.AID)
        this.wood = Number(e.W)
        this.stone = Number(e.S)
        this.food = Number(e.F)
        this.coal = Number(e.C)
        this.oil = Number(e.O)
        this.glass = Number(e.G)
        this.iron = Number(e.I)
        this.honey = Number(e.HONEY)
        this.mead = Number(e.MEAD)
        this.aqua = Number(e.A)
        e.D ? this.defence = Number(e.D) : undefined
        e.gpa ? this.getProductionData = GetProductionData(e.gpa) : undefined
        e.AC ? this.unitInventory = Array.from(e.AC).map(Unit) : undefined
        e.SHI ? this.strongHoldInventory = Array.from(e.SHI).map(Unit) : undefined
        e.HI ? this.hospitalInventory = Array.from(e.HI).map(Unit) : undefined
        e.TU ? this.travelingUnits = Array.from(e.TU).map(Unit) : undefined
        e.MC ? this.marketCarriagesCount = Number(e.MC) : undefined
        // Only from updates that carry them: a castle join leaves them out and must not wipe them.
        if (e.B !== undefined) this.hasBarracks = Boolean(e.B)
        if (e.WS !== undefined) this.hasSiegeWorkshop = Boolean(e.WS)
        if (e.DW !== undefined) this.hasDefenseWorkshop = Boolean(e.DW)
        if (e.H !== undefined) this.hasHospital = Boolean(e.H)
        // OGT is the open-gate time left in seconds, so 0 says the gates are shut and must replace an older time.
        if (e.OGT !== undefined) this.openGateUntil = Date.now() + Number(e.OGT) * 1000
        e.OGC !== undefined ? this.openGateCount = Number(e.OGC) : undefined
        e.gca?.BD ? this.buildings = Array.from(e.gca.BD).map(BuildingInfo) : undefined
        // The ground plan the Build plugin places on (castleLayout.js). `buildings` above stays for the plugins that read wodIDs.
        if (Array.isArray(e.gca?.BD) || Array.isArray(e.gca?.BG)) this.layout = parseCastleLayout(e.gca)
        e.scl?.OIDL ? this.buildingSlots = Array.from(e.scl.OIDL).map(Number) : undefined
        // this.ownerInfo: new OwnerInfo(o.O)
        //??? : Number(e.RAF)
        //??? : Number(e.RAW)
        //??? : Number(e.RAS)
        //??? : Number(e.RAB)
        //??? : Array.from(e.BG).map()
        //??? : Array.from(e.T).map()
        //??? : Array.from(e.G).map()
        //??? : Array.from(e.D).map()
        e.gca?.CI ? this.constructionItems = Array.from(e.gca.CI).map(e => new ConstructionItem(e)) : undefined
        // this.areaInfo = MapObject(new GAAAreaInfo(o.A), KID)
    }
}
class PermanentCastleData extends EventEmitter {
    constructor(e) {
        super()
        this.unlockedHorses = Array.from(e.UH).map(Number)
        this.id = Number(e.AID)
        this.kingdomID = Number(e.KID)
    }
}
class CastleInfo extends EventEmitter { //JSDOC: HACK
    constructor() {
        super()
        const e = undefined, kingdomID = undefined
        this.areaInfo = MapObject(new GAAAreaInfo(e.AI), kingdomID)
        this.id = Number(this.areaInfo.extraData[0]) ?? Number(e.AID)
        this.abandonOutpostTime = Number(e.AOT)
        this.abandonOutpostTimeCooldown = Number(e.TA)
        this.kingdomID = Number(kingdomID)
        this.wood = Number(e.W)
        this.stone = Number(e.S)
        this.food = Number(e.F)
        this.coal = Number(e.C)
        this.oil = Number(e.O)
        this.glass = Number(e.G)
        this.iron = Number(e.I)
        this.honey = Number(e.HONEY)
        this.mead = Number(e.MEAD)
        this.aqua = Number(e.A)
        this.defence = Number(e.D)
        this.getProductionData = GetProductionData(e.gpa)
        this.unitInventory = Array.from(e.AC ?? []).map(Unit)
        this.strongHoldInventory = Array.from(e.SHI ?? []).map(Unit)
        this.hospitalInventory = Array.from(e.HI ?? []).map(Unit)
        this.travelingUnits = Array.from(e.TU ?? []).map(Unit)
        this.marketCarriagesCount = Number(e.MC ?? [])
        this.hasBarracks = Boolean(e.B)
        this.hasSiegeWorkshop = Boolean(e.WS)
        this.hasDefenseWorkshop = Boolean(e.DW)
        this.hasHospital = Boolean(e.H)
        /** When the castle's gates shut, epoch milliseconds; in the past while they are shut. */
        this.openGateUntil = Date.now() + Number(e.OGT) * 1000
        this.unlockedHorses = Array.from(e.UH).map(Number)
        this.buildings = Array.from(e.gca?.BD ?? []).map(BuildingInfo)
        this.buildingSlots = Array.from(e.scl?.OIDL ?? []).map(Number)
        this.resourceTransfer = ResourceTransfer(e)
        this.troopTransfer = TroopTransfer(e)
        this.constructionItems = Array.from(e.gca.CI).map(e => new ConstructionItem(e))
    }
}
/** @type {Array<CastleInfo>} */
const castles = []
xtHandler.on("hru", (obj, r) => {
    if(r != 0)
        return
    if(!currentCastle)
        return

    // UnitInventory's keys (unitInventory, hospitalInventory, ...) are the castle's own.
    if (obj.gui)
        Object.assign(currentCastle, new UnitInventory(obj.gui))

    if(obj.gcu)
        xtHandler.emit("gcu", obj.gcu)
})
xtHandler.on("dcl", (obj, result) => {
    if(result != 0)
        return
    
    const resourceCastleList = Array.from(obj.C)
            .map(a => Array.from(a.AI).map(e => new CastleResourceInfo(e, a.KID))).flat()
    resourceCastleList.forEach(castleChanges => {
        const castle = castles.find(e => e.kingdomID == castleChanges.kingdomID && e.id == castleChanges.id)
        castleChanges.unitsSyncedAt = Date.now()
        if(castle) {
            Object.assign(castle, castleChanges)
            castle.emit("resourceUpdate")
            return
        }
        
        castles.push(castleChanges)
    })
})

xtHandler.on("gcl", (obj, result) => {
    if(result != 0)
        return
    
    const resourceCastleList = Array.from(obj.C)
            .map(a => Array.from(a.AI).map(e => new CastleAreaInfo(e, a.KID))).flat()
    resourceCastleList.forEach(castleChanges => {
        const castle = castles.find(e => e.id == castleChanges.id)
        if(castle)
            return Object.assign(castle, castleChanges)

        castles.push(castleChanges)
    })
})
xtHandler.on("fjf", (obj, result) => {
    if(result != 0)
        return
    const resourceCastleList = Array.from(obj.mir.gcl.C)
            .map(a => Array.from(a.AI).map(e => new CastleAreaInfo(e, a.KID))).flat()
    resourceCastleList.forEach(castleChanges => {
        const castle = castles.find(e => e.id == castleChanges.id)
        if(castle)
            return Object.assign(castle, castleChanges)

        castles.push(castleChanges)
    })
})
xtHandler.on("gpc", (obj, result) => {
    if(result != 0)
        return
    
    const permanentCastleData = Array.from(obj.A).map(e => new PermanentCastleData(e))

    permanentCastleData.forEach(castleChanges => {
        const castle = castles.find(e => e.id == castleChanges.id)
        if(castle)
            return Object.assign(castle, castleChanges)

        Object.assign(castleChanges, new EventEmitter())
        castles.push(castleChanges)
    })
})
/** @type {Array<UnlockInfo>} */
let unlockInfoList = []

function skipUnitTransferList(obj, result)  {
    if(result != 0 || !obj)
        return

    if (obj.UL) {
        Array.from(obj.UL).map(e => new UnlockInfo(e)).forEach(unlockInfoChanges => {
            const unlockInfo = unlockInfoList.find(e => e.kingdomID == unlockInfoChanges.kingdomID)
            if(unlockInfo) {
                return Object.assign(unlockInfo, unlockInfoChanges)
            }
            unlockInfoList.push(unlockInfoChanges)
        })
    }
    if (obj.RT) {
        castles.forEach(e => e.resourceTransfer = ResourceTransfer())
        Array.from(obj.RT).map(a =>
            castles.find(e => e.kingdomID == a.KID &&
                [AreaType.mainCastle, AreaType.externalKingdom, AreaType.beriCastle].includes(e.areaInfo.type)).resourceTransfer = ResourceTransfer(a))
    } else 
        castles.forEach(e => e.resourceTransfer = undefined)
    if (obj.UT) {
        castles.forEach(e => e.troopTransfer = undefined)
        Array.from(obj.UT).map(a => {
            const castle = castles.find(e => e.kingdomID == a.KID &&
                [AreaType.mainCastle, AreaType.externalKingdom, AreaType.beriCastle].includes(e.areaInfo.type))
            if(castle == undefined)
                debugger
            
            castle.troopTransfer = TroopTransfer(a)
        })
    } else 
        castles.forEach(e => e.troopTransfer = undefined)
}
xtHandler.on("kpi", skipUnitTransferList)
xtHandler.on("fjf", (obj, result) => skipUnitTransferList(obj?.kpi, result))
xtHandler.on("kgt", (obj, result) => skipUnitTransferList(obj?.kpi, result))
xtHandler.on("msk", (obj, result) => {
    skipUnitTransferList(obj?.kpi, result)
})
xtHandler.on("kut", (obj, result) => {
    skipUnitTransferList(obj.kpi, result)
})

const decapitalizeFirstLetter = val => 
    String(val).charAt(0).toLowerCase() + String(val).slice(1)

const capitalizeFirstLetter = val => 
    String(val).charAt(0).toUpperCase() + String(val).slice(1)

const ResourceList = obj => {
    let resource = {}
    obj.forEach(([type, amount]) => {
        const nameOverrides = {
            component1: "screws",
            component2: "blackPowder",
            component3: "saws",
            component4: "drills",
            component5: "crowbars",
            component6: "leatherStrips",
            component7: "chains",
            component8: "metalPlates",
        }
        let name = decapitalizeFirstLetter(currencies.find(e => e.JSONKey == type)?.Name)
        
        if(!name)
            return

        let realName = nameOverrides[name] ?? name
        resource[realName] = amount
    })
    return resource
}

const resources = {
    "1MinSkip": NaN,
    "5MinSkip": NaN,
    "10MinSkip": NaN,
    "30MinSkip": NaN,
    "60MinSkip": NaN,
    "5HourSkip": NaN,
    "24HourSkip": NaN,
    allianceCoin: NaN,
    barinToken: NaN,
    cargoPoints: NaN,
    castlePassageToken: NaN,
    coins: NaN,
    commonBricks: NaN,
    commonFinesand: NaN,
    commonStraw: NaN,
    commonTimber: NaN,
    screws : NaN,
    blackPowder : NaN,
    saws : NaN,
    drills : NaN,
    crowbars : NaN,
    leatherStrips : NaN,
    chains : NaN,
    metalPlates : NaN,
    decoCatalyst30: NaN,
    decoCatalyst60: NaN,
    decoCatalyst70: NaN,
    decoDust: NaN,
    dragonCharm: NaN,
    dragonriderLTPEToken: NaN,
    dragonScaleSplinters: NaN,
    dragonScaleTile: NaN,
    epicBoosterConsumable: NaN,
    epicCobblestone: NaN,
    epicMysteryBoxKey: NaN,
    epicPreciousmetals: NaN,
    epicResin: NaN,
    essence: NaN,
    fatKingToken: NaN,
    floraToken: NaN,
    fusionCurrency: NaN,
    generalsSkillsResetToken: NaN,
    goldToken: NaN,
    hasanToken: NaN,
    iceLTPEToken: NaN,
    imperialDucat: NaN,
    kaelrithToken: NaN,
    khanMedal: NaN,
    khanTablet: NaN,
    knightToken: NaN,
    legendaryBoosterConsumable: NaN,
    legendaryFabric: NaN,
    legendaryMaterial: NaN,
    legendaryRiftCoin: NaN,
    legendarySoulstone: NaN,
    legendaryToken: NaN,
    luckyWheelTicket: NaN,
    newKingLTPEToken: NaN,
    pearlRelic: NaN,
    pegasusTicket: NaN,
    plaster: NaN,
    princessToken: NaN,
    questTicket: NaN,
    rareBoosterConsumable: NaN,
    rareFarmingtools: NaN,
    rareFlint: NaN,
    rareGlue: NaN,
    rareNails: NaN,
    refinedLumber: NaN,
    refinedStone: NaN,
    relicFragment: NaN,
    resourceVillageToken: NaN,
    riftCoin: NaN,
    rubies: NaN,
    saleDaysLuckyWheelTicket: NaN,
    samuraiMedal: NaN,
    samuraiMedalBoosterKey: NaN,
    samuraiToken: NaN,
    sceatToken: NaN,
    shardAlice: NaN,
    shardAlyssa: NaN,
    shardAshira: NaN,
    shardDiana: NaN,
    shardEdric: NaN,
    shardGarrik: NaN,
    shardHasan: NaN,
    shardHoratio: NaN,
    shardKaelrith: NaN,
    shardLeo: NaN,
    shardSasaki: NaN,
    shardTizi: NaN,
    shardToril: NaN,
    shardValenta: NaN,
    shogunPointBoosterKey: NaN,
    silverToken: NaN,
    soldierBiscuit: NaN,
    tiziToken: NaN,
    xmasLTPEToken: NaN,
    dragonGlass: NaN,
    steel: NaN,
}

xtHandler.on("gcu", obj => {
    resources.coins = obj.C1
    resources.rubies = obj.C2
})

xtHandler.on("sce", obj =>
    Object.assign(resources, ResourceList(obj)))

const Feast = e => ({
    type: Number(e.T),
    deltaTime: Number(e.RT),
    result: Number(e.result)
})
async function clientStartFeast(type, areaID, kingdomID) {
    await sendXT("bfs", JSON.stringify({ T: type, CID: areaID, KID: kingdomID, PO: -1, PWR: 0 }))

    // ALREADY_PURCHASED means the running feast can't be extended: the feast plugin expects it and says so itself.
    const [obj, result] = await waitForResult("bfs", 1000 * 10, undefined, ["ALREADY_PURCHASED"])

    return Feast({ ...obj, result: result })
}
const HighscoreList = e => ({
    score: Number(e[0]),
    amount: Number(e[1]),
    playerData: new OwnerInfo(e[2])
})
const Highscore = e => ({
    eventType: Number(e.LT),
    lootID: Number(e.LID),
    list: Array.from(e.L).map(HighscoreList),
    lootRanking: Number(e.LR),
    searchVariable: String(e.SV),
    rank: Number(e.FR),
    IGH: Number(e.IGH), //TODO: figure this bitch out
    result: Number(e.result)
})


const clientGetHighscore = (LT, LID, SV) => {
    const limiter = sendXT("hgh", JSON.stringify({ LT, LID, SV: `${SV}` }))

    return async () => {
        await limiter
        const [obj, result] = await waitForResult("hgh", 1000 * 10, (obj, result) => {
            if (obj.LT != LT)
                return false
            if (obj.SV != SV)
                return false
            if (obj.LID != LID)
                return false
            return true
        })

        return Highscore({ ...obj, result: result })
    }
}
const Alliance = e => ({
    members: Array.from(e.M).map(o => new OwnerInfo(o)),
    allianceID: Number(e.AID),
    //??? : e.CF,
    mightPoints: Number(e.MP),
    description: String(e.D),
    language: String(e.ALL),
    //??? : Number(e.HP),
    //??? : Number(e.IS),
    //??? : Number(e.IA),
    //??? : Number(e.KA),
    allianceCrest: AllianceCrest(e.aee),
    //??? : Number(e.ACLS)
    //??? : Number(e.ML)
    announcement: String(e.A)
    //??? : Number(e.FR),
    //??? : Number(e.SP),
    //??? : Number(e.AP),
    //??? : Number(e.AW),
    //??? : Number(e.HAMP),
    //??? : Number(e.HF),
    //??? : Number(e.AA),
    //??? : Number(e.RT),
    //??? : Array.from(e.ADL).map(),
    //??? : Array.from(e.ABL).map(),
    //??? : AllianceStorage(e.STO),
    //??? : Object(e.AMI),
    //??? : Object(e.ACA),
    //??? : Object(e.ATC),
    //??? : Object(e.AKT),
    //??? : Object(e.AMO),
    //??? : Array.from(e.ALA).map(),
    //??? : Number(e.MF),
    //??? : Number(e.IF),
    //??? : Number(e.SRFU),
    //??? : Number(e.HRFU),

})


async function clientJoinArea(x, y, kingdomID) {
    await sendXT("joa", JSON.stringify({ PX: x, PY: y, KID: kingdomID }))

    const [obj, result] = await waitForResult("jaa", 1000 * 10, obj => {
        if (obj.KID != kingdomID)
            return false
        if (obj.gca.A[1] != x)
            return false
        if (obj.gca.A[2] != y)
            return false

        return true
    })

    const castleChanges = new CastleResourceInfo(obj.grc.gpa ?? obj.gpa, obj.KID)

    const castle = castles.find(e => e.kingdomID == castleChanges.kingdomID && e.id == castleChanges.id)

    if (!castle)
        debugger

    Object.assign(castle, castleChanges)
}

async function clientJoinCastle(areaID, kingdomID) {
    await sendXT("jca", JSON.stringify({ CID: areaID, KID: kingdomID }))

    const [obj, r] = await waitForResult("jaa", 1000 * 10, (o, r) => {
        return r != 0 || o.grc.KID == kingdomID && o.grc.AID == areaID
    })
    if (r != 0 || !obj.grc)
        return r
    obj.grc.gca ??= obj.gca
    obj.grc.gpa ??= obj.gpa
    obj.grc.scl ??= obj.gca?.scl ?? obj.scl
    
    const castleChanges = new CastleResourceInfo(obj.grc, obj.KID)

    const castle = castles.find(e => e.kingdomID == castleChanges.kingdomID && e.id == castleChanges.id)

    if (!castle)
        debugger

    Object.assign(castle, castleChanges)
    /** When the castle's layout, build queue and stock were last read from the game. */
    if (castle)
        castle.layoutAt = Date.now()
    return r
}

async function clientSearchPlayerName(playerName, kingdomID) {
    kingdomID ??= 0
    const castle = castles.find(castle => castle.kingdomID == kingdomID)
    
    await setCastle(castle, () => sendXT("wsp", JSON.stringify({ PN: playerName })))

    const [obj, result] = await waitForResult("wsp", 1000 * 10, (o, r) =>
        r != 0 || o.gaa?.OI.find(e => e.N == playerName))

    return new ServerGetAreaInfo({ ...obj.gaa, result: result })
}
const AllianceQuestPlayerScore = e => ({
    playerID: Number(e.PID),
    playerName: String(e.PN),
    level: Number(e.L),
    points: Number(e.OP),
    allianceRank: Number(e.R)
})
const AllianceQuestPointCount = e => ({
    list: Array.from(e.AQPC).map(AllianceQuestPlayerScore),
    result: Number(e.result)
})
async function clientAllianceQuestPointCount() {
    await sendXT("aqpc", JSON.stringify({}))
    const [obj, result] = await waitForResult("aqpc", 1000 * 10)

    return result == 0 ? AllianceQuestPointCount(obj) : result
}

/** "effectID&value,effectID&value" as `[[id, value]]`. */
const parseEffectList = text => String(text ?? "").split(",").filter(Boolean).map(pair => pair.split("&"))
/** A value the game sends as a number or as `[number, ...]`. */
const firstNumber = value => Number(Array.isArray(value) ? value[0] : value)
/**
 * Targets the game controls. PvP-only bonuses don't count against them, and PvE-only bonuses count only against them.
 * The Rift Raid portal's owner (-1202) is an NPC, as the game client's PlayerHelper.isNPCPlayer has it.
 */
const PVE_AREA_TYPES = new Set([AreaType.barron, AreaType.fortress, AreaType.watchTower, AreaType.stormIsland, AreaType.stormTower,
    AreaType.nomadCamp, AreaType.samCamp, AreaType.beriCamp, AreaType.khanCamp, AreaType.daimyoCastle, AreaType.riftPortal])
const gemsByID = new Map(gems.map(gem => [Number(gem.gemID), gem]))
/** Each gear set's thresholds: `{ neededItems, effects }` rows by `setID`. */
const setThresholds = Map.groupBy(equipmentSets, row => Number(row.setID))

/**
 * A commander. Its bonuses are collected as the client's LordVO.getUniqueBoni does: gear, relics, gems, gear sets
 * reached, the commander's own effects (`E`, `AE`) and the assigned general's unlocked skills. Each is
 * `{ effectID, value, ignoreCap }`, where `ignoreCap` marks gear the bonus cap doesn't limit.
 * After Lazy Lord's protocols.js. The sources are confirmed in the client; the cap-group totals are theirs (medium).
 */
class Lord {
    constructor(e) {
        this.lordID = Number(e.ID)
        this.lordPosition = Number(e.VIS)
        this.name = String(e.N)
        this.generalID = Number(e.GID)
        this.generalLevel = Number(e.L)

        this.bonuses = []
        const add = (effectID, value, ignoreCap = false) => {
            if (effects.some(x => x.effectID == effectID) && Number.isFinite(Number(value)))
                this.bonuses.push({ effectID: String(effectID), value: Number(value), ignoreCap })
        }
        const addGearEffect = (equipmentEffectID, value) => {
            const gearEffect = equipmentEffects.find(x => x.equipmentEffectID == equipmentEffectID)
            if (gearEffect)
                add(gearEffect.effectID, value, gearEffect.ignoreCap == 1)
        }
        // [relicEffectID, power, value or [value]]
        const addRelicEffect = ([relicEffectID, , value]) => {
            const relicEffect = relicEffects.find(x => x.id == relicEffectID)
            if (relicEffect)
                add(relicEffect.effectID, firstNumber(value))
        }

        const setCounts = new Map()
        const countSet = setID => Number(setID) > 0 && setCounts.set(Number(setID), (setCounts.get(Number(setID)) ?? 0) + 1)
        const gemsCounted = new Set()
        // [id, slot, wearer, rarity, graphic, effects, uniqueID, setID, enchantment, duration, gemID, type, relic data]
        for (const equipment of e.EQ ?? []) {
            if (equipment[11] == 3) {
                equipment[5]?.forEach(addRelicEffect)
                // Relic data: [relicType, category, might, relic gem: [id, type, category, might, effects, enchantment]]
                equipment[12]?.[3]?.[4]?.forEach(addRelicEffect)
            } else {
                equipment[5]?.forEach(([equipmentEffectID, value]) => addGearEffect(equipmentEffectID, firstNumber(value)))
                const gem = gemsByID.get(Number(equipment[10]))
                // The client's mergeBoni sets aside a gem bonus that triggers only by chance.
                if (gem && (gem.triggerChance == undefined || gem.triggerChance == 100))
                    parseEffectList(gem.effects).forEach(([effectID, value]) => add(effectID, value))
                if (gem && !gemsCounted.has(gem.gemID)) {
                    gemsCounted.add(gem.gemID)
                    countSet(gem.setID)
                }
            }
            countSet(equipment[7])
        }
        // Each gear set threshold reached adds its effects, which are gear effect ids.
        for (const [setID, count] of setCounts)
            for (const threshold of setThresholds.get(setID) ?? [])
                if (Number(threshold.neededItems) <= count)
                    parseEffectList(threshold.effects).forEach(([equipmentEffectID, value]) => addGearEffect(equipmentEffectID, value))
        // The client reads E as the commander's own effects and AE as its area effects: [effectID, [value], source].
        for (const list of [e.E, e.AE])
            list?.forEach(([effectID, value]) => add(effectID, firstNumber(value)))
    }

    /** The assigned general's unlocked skills, read when needed: the generals list (`gie`) can come after the commanders. */
    generalBonuses() {
        const general = generals.find(g => g.GID == this.generalID)
        return (general?.SIDS ?? []).flatMap(skillID => parseEffectList(generalSkills.find(x => x.skillID == skillID)?.effects))
            .filter(([effectID, value]) => effects.some(x => x.effectID == effectID) && Number.isFinite(Number(value)))
            .map(([effectID, value]) => ({ effectID: String(effectID), value: Number(value), ignoreCap: false }))
    }

    /**
     * The commander's bonuses against a target of `areaType`, by effect type name. Only bonuses for that target count,
     * and not PvP-only ones against a game target or PvE-only ones against a player. Each cap group (`capID`) is
     * capped as a whole, then the gear that ignores the cap is added.
     * @param {number} [areaType] undefined counts only bonuses that apply everywhere, PvE and PvP alike
     */
    totalEffects(areaType, extraBonuses = []) {
        const pve = PVE_AREA_TYPES.has(Number(areaType))
        const groups = new Map()
        for (const bonus of [...this.bonuses, ...this.generalBonuses(), ...extraBonuses]) {
            const effect = effects.find(x => x.effectID == bonus.effectID)
            if (!effect)
                continue
            const areaTypes = effect.areaTypeID ? String(effect.areaTypeID).split(",").map(Number) : []
            if (areaTypes.length > 0 && !areaTypes.includes(Number(areaType)))
                continue
            if (areaType != undefined && (pve ? effect.isPvPFight == 1 : effect.isPvEFight == 1))
                continue
            const key = `${effect.effectTypeID}|${effect.capID ?? `effect${bonus.effectID}`}`
            const group = groups.get(key) ?? { effect, capped: 0, uncapped: 0 }
            group[bonus.ignoreCap ? "uncapped" : "capped"] += bonus.value
            groups.set(key, group)
        }
        const totals = {}
        for (const { effect, capped, uncapped } of groups.values()) {
            const name = effectTypes.find(x => x.effectTypeID == effect.effectTypeID)?.name
            if (!name)
                continue
            const maxCap = Number(effectCaps.find(x => x.capID == effect.capID)?.maxTotalBonus ?? Infinity)
            totals[name] = (totals[name] ?? 0) + Math.min(maxCap, capped) + uncapped
        }
        return totals
    }

    /** Bonuses that apply everywhere, such as speed and loot, for picking a commander. */
    get effects() {
        return this.totalEffects(undefined)
    }

    /**
     * @param {number} [type] the target's area type: adds the bonuses that apply only against it
     * @param {Array<[effectID, value]>} [areaEffects] more bonuses
     */
    getEffects(type, areaEffects = []) {
        return this.totalEffects(type, areaEffects.map(([effectID, value]) => ({ effectID: String(effectID), value: firstNumber(value) || 0, ignoreCap: false })))
    }
}
/** @type {Array<Movement>} */
const movements = []
/**
 * How long after the game's own time a march counts as over. The game removes a movement a few seconds late, and
 * refuses its commander as busy (LORD_IS_USED) until then. Lazy Lord's capture saw the removal 6 s late
 * (their protocols.js, MOVEMENT_DONE_AFTER_MS; medium confidence, one capture).
 */
const MOVEMENT_DONE_AFTER_MS = 10 * 1000
const movementEvents = new EventEmitter()
/** Each listed movement's timer that ends it. */
const endTimers = new WeakMap()
function endWhenDone(movement) {
    clearTimeout(endTimers.get(movement))
    endTimers.set(movement, setTimeout(() => endMovement(movement), Math.max(0, movement.endsAt - Date.now() + MOVEMENT_DONE_AFTER_MS)))
}
/** @param {Movement} movement */
async function newMovement(movement) {
    if (isNaN(playerInfo.playerID))
        playerInfo.playerID = Number(await new Promise(r => xtHandler.once("gpi", ({PID}) => r(PID))))

    const e = movements.find(e => e.id == movement.id)
    if(e) {
        const sightingChanged = e.canSeeArmy != movement.canSeeArmy
        // The same id listed again, such as a march turned home, can end at another time. A listing that names no
        // commander keeps the one the march had, which is freed when the march ends.
        const endedAt = e.endsAt, lord = e.lord
        Object.assign(e, movement)
        if (!Number.isFinite(e.lord.lordID))
            e.lord = lord
        if (e.endsAt != endedAt)
            endWhenDone(e)
        if(sightingChanged)
            movementEvents.emit("outgoing", e)
        return
    }

    movements.push(movement)
    
    // console.log(`New movement: lordID: ${movement.lord.lordID}, lordName: ${movement.lord.name}, name: ${movement.owner.name}`)
    
    movementEvents.emit("outgoing", movement)

    if (movement.targetOwner.ownerID == movement.owner.ownerID)
        movementEvents.emit("returning", movement)
    endWhenDone(movement)
}
/**
 * Takes a movement off the list and says it is over: "ended" for any movement, "return" too for a march home.
 * By identity: a recalled station's march home reuses its id and must outlive the station's own timer.
 */
function endMovement(movement) {
    const movementIndex = movements.indexOf(movement)
    if (movementIndex == -1)
        return
    movements.splice(movementIndex, 1)
    if (movement.targetOwner.ownerID == movement.owner.ownerID)
        movementEvents.emit("return", movement)
    movementEvents.emit("ended", movement)
}
class Resources {
    constructor(e) {
        this.wood = Number(e?.W ?? 0)
        this.stone = Number(e?.S ?? 0)
        this.food = Number(e?.F ?? 0)
        this.coal = Number(e?.C ?? 0)
        this.oil = Number(e?.O ?? 0)
        this.glass = Number(e?.G ?? 0)
        this.iron = Number(e?.I ?? 0)
        this.honey = Number(e?.HONEY ?? 0)
        this.mead = Number(e?.MEAD ?? 0)
        this.aqua = Number(e?.A ?? 0)
    }
}
class Movement {
    /** @param {Array<OwnerInfo>} ownerInfo */
    constructor(movement, ownerInfo) {
        if(movement.M.T == undefined)
            debugger

        this.id = Number(movement.M.MID)
        this.type = Number(movement.M.T)
        this.kingdomID = Number(movement.M.KID)
        this.totalTime = Number(movement.M.TT) * 1000
        this.deltaTime = Number(movement.M.PT) * 1000 + Date.now()
        /** When the march ends, epoch milliseconds. In the past for an army that already stands in its castle. */
        this.arrivesAt = Date.now() + this.totalTime - Number(movement.M.PT) * 1000
        /**
         * When the movement is over, epoch milliseconds: its arrival plus the rest of any stay at the target. `UM.TWD`
         * is the whole stay and `UM.PWD` the part already over, in seconds (docs/protocol/stationing.md). PT counts
         * the stay too, so the rest counts from now once the army stands there.
         */
        this.endsAt = Math.max(this.arrivesAt, Date.now()) + Math.max(0, Number(movement.UM?.TWD ?? 0) - Number(movement.UM?.PWD ?? 0)) * 1000

        this.lord = new Lord(movement.UM?.L ?? {})
        /** The game's attack advisor run this march belongs to (docs/protocol/advisors.md). A plain attack may carry `AAT` with `AAC` 0. */
        this.advisor = movement.UM?.AAC > 0 ? { type: Number(movement.UM.AAT), number: Number(movement.UM.AAN), count: Number(movement.UM.AAC), last: movement.UM.AAL == 1 } : undefined
        this.owner = ownerInfo.find(o => o.ownerID == Number(movement.M.OID)) ?? { ownerID : Number(movement.M.OID) }
        this.targetOwner = ownerInfo.find(o => o.ownerID == Number(movement.M.TID)) ?? new OwnerInfo({ OID : Number(movement.M.TID) })
        this.sourceOwner = ownerInfo.find(o => o.ownerID == Number(movement.M.SID)) ?? new OwnerInfo({ OID : Number(movement.M.SID) })
        this.targetAttack = MapObject(new GAAAreaInfo(movement.M.TA), movement.M.KID)
        this.sourceAttack = MapObject(new GAAAreaInfo(movement.M.SA), movement.M.KID)

        this.horseType = Number(movement.M.HBW)

        const army = movement.GA ?? movement.FA
        this.canSeeArmy = !!army

        this.left = Array.from(army?.L ?? []).map(Unit)
        this.middle = Array.from(army?.M ?? []).map(Unit)
        this.right = Array.from(army?.R ?? []).map(Unit)
        this.courtyard = Array.from(army?.RW ?? []).map(Unit)

        this.station = Array.from(movement.A ?? []).map(Unit)
        this.resources = new Resources(Object.fromEntries(movement.G ?? []))
        if (bladeMovements.isIslandMarch(movement))
            bladeMovements.note(this.id, this.arrivesAt)
        else
            newMovement(this)
    }
}

movementEvents.on("return", async (/** @type {Movement} */ movement) => {
    if (movement.owner.ownerID != playerInfo.playerID)
        return
    if (movement.targetOwner.ownerID != playerInfo.playerID)
        return

    const castle = castles.find(castle => castle.kingdomID == movement.kingdomID && castle.id == movement.targetAttack.extraData[0])
    if (!castle?.unitInventory)
        return
    // A castle list fetched since the march landed already counts the returned units.
    const marchEndedAt = Math.min(movement.arrivesAt, Date.now())
    if (castle.unitsSyncedAt >= marchEndedAt)
        return
    movement.station.forEach(unit => {
        const unitInInventory = unit.unitInfo && castle.unitInventory.find(e => e.unitInfo?.wodID == unit.unitInfo.wodID)
        if(unitInInventory)
            return unitInInventory.amount += unit.amount
        castle.unitInventory.push(unit)
    })
    Object.entries(movement.resources).forEach((([key,value]) => {
        castle[key] = Math.min(castle[key] + value, castle.getProductionData[`maxAmount${capitalizeFirstLetter(key)}`])
    }))
    castle.emit("resourceUpdate", movement.resources)
})
xtHandler.on("cra", (o, r) => r == 0 ? 
    new Movement(o.AAM, Array.from(o.O ?? []).map(o => new OwnerInfo(o))) : undefined)


xtHandler.on("cat", (o, r) => {
    if(r == 0) 
        new Movement(o.A, Array.from(o.O ?? []).map(o => new OwnerInfo(o)))
})
// A station reply carries the new march, and a recall reply the same march turned home (docs/protocol/stationing.md).
xtHandler.on("cds", (o, r) => r == 0 && o.A?.M ? new Movement(o.A, Array.from(o.O ?? []).map(o => new OwnerInfo(o))) : undefined)
xtHandler.on("mcm", (o, r) => {
    if (r != 0 || !o.A?.M)
        return
    // A station still on its way would take the march home's fields but end at its own arrival time.
    const index = movements.findIndex(m => m.id == Number(o.A.M.MID))
    const [outbound] = index == -1 ? [] : movements.splice(index, 1)
    const march = o.A.UM || !outbound ? o.A : { ...o.A, UM: { L: { ID: outbound.lord.lordID, VIS: outbound.lord.lordPosition } } }
    new Movement(march, Array.from(o.O ?? []).map(o => new OwnerInfo(o)))
})
// The client reads a crm's A as one more map movement, the trip out and the way back alike (CRMCommand), and a movement
// with an id it already holds replaces the old one (parseMapMovementArray). Type 4 is a market movement.
xtHandler.on("crm", (o, r) => {
    if (r != 0 || !o.A?.M)
        return
    const earlier = movements.find(m => m.id == Number(o.A.M.MID))
    if (earlier)
        endMovement(earlier)
    new Movement(o.A, Array.from(o.O ?? []).map(o => new OwnerInfo(o)))
})
xtHandler.on("gam", (o, r) => r == 0 ? 
    Array.from(o.M ?? []).map(e => new Movement(e, Array.from(o.O ?? []).map(o => new OwnerInfo(o)))) : undefined)

/**
 * Asks the game for the movement list (`gam`): marches the bot missed come in through the handler above, and the
 * player's own marches the game no longer lists are over (Lazy Lord's protocols.js syncMovements). Resolves whether the
 * game answered. commander.js asks after a LORD_IS_USED, at most every 30 seconds.
 */
async function syncMovements() {
    const known = movements.filter(movement => movement.owner?.ownerID == playerInfo.playerID)
    await sendXT("gam", JSON.stringify({}))
    const [obj, result] = await waitForResult("gam", 1000 * 10)
    if (result != 0)
        return false
    const listed = new Set(Array.from(obj?.M ?? []).map(entry => Number(entry?.M?.MID)))
    for (const movement of known)
        if (!listed.has(movement.id))
            endMovement(movement)
    return true
}

// The game removed a movement before its time, such as a cancelled attack (docs/protocol/movements.md). `dms` is the
// game's delete-message reply and says nothing about movements.
xtHandler.on("mrm", (obj, result) => {
    if (result != 0)
        return
    bladeMovements.forget(obj?.MID)
    const movement = movements.find(e => e.id == Number(obj?.MID))
    if (movement)
        endMovement(movement)
})

async function clientGetAllianceByID(allianceID) {
    await sendXT("ain", JSON.stringify({ AID: allianceID }))

    const [obj, result] = await waitForResult("ain", 1000 * 10, (obj, result) =>
        result != 0 || obj?.A.AID == allianceID)

    return result == 0 ? Alliance(obj.A) : { result }
}
async function clientGetAllianceByName(name) {
    await sendXT("hgh", JSON.stringify({ LT: 11, SV: name }))

    const [obj, result] = await waitForResult("hgh", 1000 * 60 * 5, (obj, result) => {
        if (result != 0)
            return true

        if (obj.LT != 11 || obj.SV.toLowerCase() != name.toLowerCase())
            return false
        return true
    })

    let item = obj?.L?.find(e => e[2][1].toLowerCase() == name.toLowerCase())
    
    if (item == undefined)
        throw Error("ALLIANCE_NOT_FOUND")

    return clientGetAllianceByID(item[2][0])
}

const getKingdomID = areaInfo => {
    if(areaInfo.type == 2)
        return areaInfo.extraData[3]
    if(areaInfo.type == 11)
        return areaInfo.extraData[4]
    return undefined
}

xtHandler.on("gaa", (obj, result) => {
    if(result != 0)
        return

    obj.result = result

    obj.KID ??= getKingdomID(new GAAAreaInfo(obj?.AI[0]))

    const read = new ServerGetAreaInfo(obj)
    seenPlaces.note(read.kingdomID, read.areaInfo ?? [], castles)
    return read
})
xtHandler.on("ssi", (obj, r) => r == 0 ? new ServerGetAreaInfo(obj.gaa) : undefined)
xtHandler.on("msd", (obj, r) => {
    if(r != 0)
        return

    const areaInfo = new GAAAreaInfo(obj.AI)

    MapObject(areaInfo, getKingdomID(areaInfo))
})

const mainCastle = () => castles.find(castle => castle.kingdomID == KingdomID.greatEmpire && castle.areaInfo?.type == AreaType.mainCastle)
watchDefence(mainCastle, Unit, castle => currentCastle !== undefined && currentCastle.kingdomID != castle.kingdomID)
watchCastleList()

/** The Khan camp rows, for the rage a hit earns; empty when the game's items lack the table. */
let khanCamps = []
try {
    khanCamps = require("./paths.js").loadItem("eventAutoScalingCamps")
} catch (error) {
    console.debug("khanCampsUnreadable", String(error?.message ?? error))
}
/** The ids of the Khan camps on the bot's map: a camp's area info holds it at `extraData[6]`, as attackKhan.js reads it. */
const khanCampsOnMap = () => Object.values(map).flatMap(ref => {
    const area = ref.deref()
    return area?.type == AreaType.khanCamp ? [Number(area.extraData[6])] : []
})

function updateStatus() {
    clearTimeout(reportTimer)
    reportTimer = undefined
    const rage = khanRage()
    status.resources = resources
    status.readBack = buildReadBack({
        castles, movements, playerID: playerInfo.playerID, allianceID: playerInfo.alliance?.id, seen: seenPlaces.near(),
        mainCastle: mainCastle(), defence: lastDefence(), khanRage: rage, khanCamps, khanCampsOnMap: rage ? khanCampsOnMap() : [],
    })
    parentPort.postMessage([ActionType.StatusUser, status])
}

xtHandler.on("gcu", updateStatus)
xtHandler.on("sce", updateStatus)

/** Marches, castle lists and defence reads come in bunches, so the snapshot goes out once, this long after the first, in milliseconds. */
const REPORT_AFTER_MS = 1000
let reportTimer
function updateStatusSoon() {
    reportTimer ??= setTimeout(updateStatus, REPORT_AFTER_MS)
    reportTimer.unref?.()
}
movementEvents.on("outgoing", updateStatusSoon)
movementEvents.on("ended", updateStatusSoon)
xtHandler.on("dcl", updateStatusSoon)
xtHandler.on("dfc", updateStatusSoon)
events.once("unload", () => clearTimeout(reportTimer))

/** When the game last put the player in an area (`jaa`), asked for or not. */
let joinedAt = 0
/**
 * The game forgets which castle the player is in after a few minutes, without a message, and then refuses commands
 * that name no castle with NOT_IN_OWNED_CASTLE. Lazy Lord found this live and joins again past 2 minutes (medium).
 */
const JOIN_FRESH_MS = 2 * 60 * 1000
/**
 * The production lists each castle's join showed, or a later reply to an order given in it:
 * `${kingdomID}:${castleID}` to LID to `{ spl, at }`.
 */
const joinQueues = new Map()

/** The list an order's reply carries names no castle: it is the newest list of the castle the order went to, the one the player is in. */
function noteOrderedList(spl, lid) {
    if (!currentCastle || !Number.isInteger(lid))
        return
    const key = `${currentCastle.kingdomID}:${currentCastle.id}`
    joinQueues.set(key, (joinQueues.get(key) ?? new Map()).set(lid, { spl, at: Date.now() }))
}
// `bup` (Recruit, Toolsmith) answers with the list it ordered on, `hru` (Heal) with the hospital list (docs/protocol/heal.md).
xtHandler.on("bup", (obj, result) => result == 0 && noteOrderedList(obj?.spl, obj?.spl?.LID))
xtHandler.on("hru", (obj, result) => result == 0 && obj?.spl && noteOrderedList(obj.spl, obj.spl.LID ?? 2))

// Every jaa moves the player, asked for or not: currentCastle follows it, and is undefined outside the account's castles.
xtHandler.on("jaa", (obj, result) => {
    if (result != 0)
        return
    const kingdomID = obj?.grc?.KID ?? obj?.KID
    const areaID = obj?.grc?.AID
    currentCastle = castles.find(castle => castle.kingdomID == kingdomID && castle.id == areaID)
    joinedAt = Date.now()

    // The client reads spl0 to spl3 as the castle's production lists (CastleModel.militaryData.parse_SPL).
    const queues = new Map()
    for (const spl of [obj.spl0, obj.spl1, obj.spl2, obj.spl3])
        if (Number.isInteger(spl?.LID))
            queues.set(spl.LID, { spl, at: joinedAt })
    joinQueues.set(`${kingdomID}:${areaID}`, queues)
})
/** Makes the next setCastle join again, after the player was moved where the game sends no jaa (such as Blade Coast's map). */
const forgetCurrentCastle = () => { currentCastle = undefined }
// ggeBot.js emits this when the game refuses a command with NOT_IN_OWNED_CASTLE (53).
xtHandler.on("notInOwnedCastle", forgetCurrentCastle)
/**
 * The production list `lid` of a castle as its last join, or a later order's reply, showed it, `{ spl, at }`, or
 * undefined when neither showed it.
 * LID 0 is the barracks, 1 the siege workshop and 2 the hospital, per Lazy Lord (medium).
 */
const castleQueue = (kingdomID, castleID, lid) => joinQueues.get(`${kingdomID}:${castleID}`)?.get(Number(lid))

let kingdomCallbacks = new Map()
let kingdomInUse = false

/**
 * 
 * @param {CastleInfo} castle 
 * @param {*} callback 
 * @returns 
 */
let setCastle = (castle, callback) => new Promise(async (resolve, reject) => {
    let callbacks = kingdomCallbacks.get(castle)
    if(!callbacks) {
        callbacks = []
        kingdomCallbacks.set(castle, callbacks)
    }
    
    callbacks.push(keepOwner(async castle => {
        try {
            if (castle && (currentCastle != castle || Date.now() - joinedAt > JOIN_FRESH_MS)) {
                if(await clientJoinCastle(castle.id, castle.kingdomID) != 0)
                    throw new Error("FAILED_TO_SET_CASTLE")
            }
            // No castle means any castle will do, so the one the player is in stays.
            if (castle)
                currentCastle = castle
            resolve(await callback())
        }
        catch (e) {
            reject(e)
        }
    }))

    if (kingdomInUse)
        return

    kingdomInUse = true

    for (let wasntEmpty = true; wasntEmpty;) {
        wasntEmpty = false
        for (const [key, value] of kingdomCallbacks.entries()) {
            while (value.length > 0) {
               await (value.shift())(key)
               wasntEmpty = true
            }
        }
    }

    kingdomInUse = false
})

module.exports = {
    spiralCoordinates,
    oneAtATime,
    lookTurn,
    shopTurn,
    goodsTransferTurn,
    troopTransferTurn,
    kingdomSkipTurn,
    setCastle,
    forgetCurrentCastle,
    syncMovements,
    castleQueue,
    movementEvents,
    movements,
    castles,
    resources,
    unlockInfoList,
    activeEvent,
    ClientCommands: {
        preSpyInfo : clientPreSpyInfo,
        getNextMapObject : clientGetNextMapObject,
        skipTarget : clientSkipTarget,
        getHighScore: clientGetHighscore,
        getAreaInfo: getAreaInfo,
        startFeast: clientStartFeast,
        getStormIslandInfo: clientGetStormIslandInfo,
        kingdomUnitTransfer: clientKingdomUnitTransfer,
        kingdomTroopTransfer: clientKingdomTroopTransfer,
        sendCarts: clientSendCarts,
        skipResourceTransfer: clientSkipResourceTransfer,
        activeQuestList: clientActiveQuestList,
        joinArea: clientJoinArea,
        searchPlayerName: clientSearchPlayerName,
        allianceQuestPointCount: clientAllianceQuestPointCount,
        getAllianceByID: clientGetAllianceByID,
        getAllianceByName : clientGetAllianceByName,
        joinCastle: clientJoinCastle
    },
    ClassTypes: {
        UnitInventory,
        OwnerInfo,
        ServerGetAreaInfo,
        Lord,
        GAAAreaInfo,
        Movement,
        CastleInfo,
        BuildingInfo,
        Unit,
        KingdomInfo
    },
    KingdomSkipType,
    HighscoreType,
    KingdomID,
    AreaType
}
