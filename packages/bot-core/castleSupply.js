/**
 * Brings a castle the resources its plugins are short of from the player's other castles, such as tower loot that lies
 * in the kingdom it was won in. Recruit and tools and the Refinery and Toolsmith each say what their castles lack, and
 * this module sends it for both, so they share the one goods transfer the game takes into each kingdom.
 *
 * A castle of the same kingdom sends wood and stone by market cart. Another kingdom sends by kingdom transfer (`kgt`),
 * which always lands in the target kingdom's main castle, so what an outpost lacks goes there first and on by cart.
 */
const err = require("./err.json")
const { playerInfo } = require("./ggeBot.js")
const { castles, ClientCommands, AreaType } = require("./protocols.js")
const { pause } = require("./pacing.js")
const { armyGap } = require("./armyGap.js")
const { marketInfo, cartCapacity } = require("./carts.js")
const { loadItem } = require("./paths.js")
const { asCaller } = require("./requestOwner.js")
const { secondsLeft } = require("./transferSkips.js")

/** The resources a transfer brings: the game's code, the storehouse size, whether carts take it, and whether only Legend players may send it between kingdoms. */
const GOODS = {
    wood: { code: "W", max: "maxAmountWood", cart: true },
    stone: { code: "S", max: "maxAmountStone", cart: true },
    coal: { code: "C", max: "maxAmountCoal", legend: true },
    oil: { code: "O", max: "maxAmountOil", legend: true },
    glass: { code: "G", max: "maxAmountGlass", legend: true },
    iron: { code: "I", max: "maxAmountIron", legend: true },
}
/** The game's transfer window offers coal, oil, glass and iron only from this level. */
const LEGEND_LEVEL = 70
/** The Storm Islands and Berimond never send: their stock is for their own troops and events. */
const NEVER_SENDS = new Set([4, 10])
/** An amount under this is not worth a transfer, which takes 2 hours. */
const MIN_SEND = 1000
/** What a plugin said it lacks counts this long, a little over two of its rounds. */
const WANT_TTL_MS = 35 * 60_000
/** The castles a kingdom transfer lands in. */
const LANDING = new Set([AreaType.mainCastle, AreaType.externalKingdom])
/** The share of a kingdom transfer lost on the way into each kingdom, in %: 25 into the Great Empire, 20 elsewhere. */
const travelTax = new Map(loadItem("kingdoms").map(k => [Number(k.kID), Number(k.resourceTravelTaxRate)]))
const arriving = kingdomID => 1 - (travelTax.get(kingdomID) ?? 25) / 100

/** What each plugin's castles lack, `{ lacking: Map<castle key, { wood: n, … }>, keep, at }`, by plugin. */
const wants = new Map()
/** When the carts on their way to a castle arrive, by `<castle key>:<resource>`. */
const cartsDue = new Map()

const keyOf = castle => `${castle.kingdomID}:${castle.id}`
const castleBy = key => castles.find(c => keyOf(c) == key)
const landingOf = kingdomID => castles.find(c => c.kingdomID == kingdomID && LANDING.has(c.areaInfo?.type))
const amountOf = (castle, name) => Number(castle[name]) || 0
/** How much more of a resource the castle can store. Without a storehouse size there is no limit. */
function roomFor(castle, name) {
    const room = Number(castle.getProductionData?.[GOODS[name].max]) - amountOf(castle, name)
    return Number.isFinite(room) ? Math.max(0, room) : Infinity
}

/** Whether a goods transfer into the kingdom is still on its way: the game takes one at a time. */
const transferOnItsWay = kingdomID => secondsLeft(landingOf(kingdomID)?.resourceTransfer) > 0

/** Until when each kingdom's next goods transfer is kept for food, by kingdom. */
const keptForFood = new Map()
/** Keeps the kingdom's next goods transfer for a castle whose food runs out, for `ms`; 0 gives it back. */
const keepForFood = (kingdomID, ms) => keptForFood.set(kingdomID, Date.now() + ms)

/** Everything the plugins lack now, `{ castle, goods }` for each castle: the plugins' amounts add up, less what carts are bringing. */
function lackingNow() {
    const total = new Map()
    for (const [source, want] of wants) {
        if (Date.now() - want.at > WANT_TTL_MS) {
            wants.delete(source)
            continue
        }
        for (const [key, goods] of want.lacking)
            for (const [name, n] of Object.entries(goods)) {
                if (!(n > 0) || (cartsDue.get(`${key}:${name}`) ?? 0) > Date.now())
                    continue
                const entry = total.get(key) ?? {}
                entry[name] = (entry[name] ?? 0) + n
                total.set(key, entry)
            }
    }
    return [...total].map(([key, goods]) => ({ castle: castleBy(key), goods })).filter(({ castle }) => castle && !NEVER_SENDS.has(castle.kingdomID))
}
const keepNow = () => Math.max(0, ...[...wants.values()].map(want => want.keep))

/** Takes what carts are bringing off what the plugins asked for, so it isn't sent again once it has landed. */
function settle(key, name, amount) {
    for (const { lacking } of wants.values()) {
        const goods = lacking.get(key)
        const taken = Math.min(goods?.[name] ?? 0, amount)
        if (taken > 0) {
            goods[name] -= taken
            amount -= taken
        }
    }
}

/**
 * What a castle can give away: what it holds above `keep` and above what it lacks itself. A castle that lacks a
 * resource never sends it.
 */
function spare(castle, name, keep, lacking) {
    if (lacking.some(l => l.castle === castle && l.goods[name] > 0))
        return 0
    return Math.max(0, Math.floor(amountOf(castle, name) - keep))
}

let legendLogged = false
/** Leaves out what the account may not send between kingdoms yet. */
function allowed(name) {
    if (!GOODS[name].legend || Number(playerInfo.playerLevel) >= LEGEND_LEVEL)
        return true
    if (!legendLogged)
        console.warn("craftingFeedNeedsLegend")
    legendLogged = true
    return false
}

/** Sends wood and stone by cart from castles of the same kingdom, and takes what it sent off `lacking`. */
async function sendByCart(lacking, keep, dryRun) {
    let market
    for (const { castle, goods } of lacking)
        for (const name of Object.keys(goods).filter(n => GOODS[n].cart)) {
            const from = castles.filter(c => c !== castle && c.kingdomID == castle.kingdomID && Number.isInteger(c.id))
                .map(c => ({ c, n: spare(c, name, keep, lacking) })).sort((a, b) => b.n - a.n)[0]
            const wanted = Math.min(goods[name], roomFor(castle, name))
            if (!(from?.n >= MIN_SEND) || !(wanted >= MIN_SEND))
                continue
            market ??= await marketInfo()
            const info = market?.get(from.c.id)
            const amount = Math.min(wanted, from.n, (Number(info?.AC) || 0) * cartCapacity(from.c, info))
            if (!(amount >= MIN_SEND))
                continue
            const request = { SID: from.c.id, TX: castle.areaInfo.x, TY: castle.areaInfo.y, G: [[GOODS[name].code, amount]] }
            if (dryRun) {
                console.log("dryRunCrm", JSON.stringify(request))
                goods[name] -= amount
                continue
            }
            await armyGap()
            const { result, carts, seconds } = await ClientCommands.sendCarts(from.c, request.TX, request.TY, -1, request.G).catch(error => ({ result: String(error?.message ?? error) }))
            if (result !== 0) {
                console.warn("sendResourcesRefused", err[result] ?? result, " ", JSON.stringify(request))
                continue
            }
            console.log("sendResourcesSent", JSON.stringify(request))
            from.c[name] -= amount
            info.AC = Number(info.AC) - (carts || Number(info.AC))
            cartsDue.set(`${keyOf(castle)}:${name}`, Date.now() + (seconds || 1800) * 1000)
            goods[name] -= amount
            settle(keyOf(castle), name, amount)
            await pause(2000, 4000)
        }
}

/**
 * What a kingdom transfer should bring to `landing`: what it lacks, and the wood and stone the kingdom's outposts lack
 * beyond what it can pass on, no more than it can store.
 */
function transferFor(landing, lacking, keep) {
    const own = {}, passOn = {}
    for (const { castle, goods } of lacking.filter(l => l.castle.kingdomID == landing.kingdomID))
        for (const [name, n] of Object.entries(goods)) {
            if (!(n > 0) || !allowed(name))
                continue
            if (castle === landing)
                own[name] = n
            else if (GOODS[name].cart)
                passOn[name] = (passOn[name] ?? 0) + n
        }
    // What an outpost gets leaves the landing castle by cart, so that castle needs its own share and its reserve first.
    const total = { ...own }
    for (const [name, n] of Object.entries(passOn))
        total[name] = Math.max(0, own[name] ? own[name] + n + keep : n + keep - amountOf(landing, name))
    const share = arriving(landing.kingdomID)
    return Object.entries(total).map(([name, n]) => [name, Math.min(Math.ceil(n / share), Math.floor(roomFor(landing, name) / share))])
}

/** Sends one kingdom transfer into each kingdom that lacks something, from the castle that can spare the most of it. */
async function sendByTransfer(lacking, keep, dryRun) {
    for (const kingdomID of new Set(lacking.map(l => l.castle.kingdomID))) {
        const landing = landingOf(kingdomID)
        if (!landing || transferOnItsWay(kingdomID) || (keptForFood.get(kingdomID) ?? 0) > Date.now())
            continue
        const wanted = transferFor(landing, lacking, keep).filter(([, n]) => n >= MIN_SEND)
        if (wanted.length == 0)
            continue
        const total = goods => goods.reduce((sum, [, n]) => sum + n, 0)
        const pick = castles
            .filter(c => c.kingdomID != kingdomID && !NEVER_SENDS.has(c.kingdomID) && Number.isInteger(c.id))
            .map(from => ({ from, goods: wanted.map(([name, n]) => [name, Math.min(n, spare(from, name, keep, lacking))]).filter(([, n]) => n >= MIN_SEND) }))
            .filter(o => o.goods.length > 0)
            .sort((a, b) => total(b.goods) - total(a.goods))[0]
        if (!pick) {
            console.log("craftingFeedNoSender", kingdomID, " ", JSON.stringify(Object.fromEntries(wanted)))
            continue
        }
        const goods = pick.goods.map(([name, n]) => [GOODS[name].code, n])
        const request = { SCID: pick.from.id, SKID: pick.from.kingdomID, TKID: kingdomID, G: goods }
        if (dryRun) {
            console.log("dryRunKgt", JSON.stringify(request))
            continue
        }
        const result = await ClientCommands.kingdomUnitTransfer(request.SCID, request.SKID, request.TKID, goods)
        if (result === 0) {
            for (const [name, n] of pick.goods)
                pick.from[name] -= n
            console.log("craftingResourcesSent", JSON.stringify(request))
        } else
            console.warn("craftingTransferRefused", err[result] ?? result, " ", JSON.stringify(request))
        await pause(2000, 4000)
    }
}

/** One round of sending at a time: two plugins' rounds may overlap, and both read the same stock. */
let turn = Promise.resolve()
const inTurn = round => turn = turn.then(round, round)

/**
 * Says what `source`'s castles lack now, `Map<castle, { wood: n, … }>`, in place of what it said before, and sends what
 * can go. `keep` is what a sending castle holds back of each resource. A dry run only logs its own orders and leaves the
 * other plugins' alone.
 */
function supply(source, lacking, { keep = 0, dryRun = false } = {}) {
    const round = async () => {
        const mine = new Map([...lacking].map(([castle, goods]) => [keyOf(castle), { ...goods }]))
        const held = dryRun ? new Map(wants) : undefined
        if (dryRun)
            wants.clear()
        wants.set(source, { lacking: mine, keep, at: Date.now() })
        try {
            const now = lackingNow(), kept = keepNow()
            await sendByCart(now, kept, dryRun)
            await sendByTransfer(now, kept, dryRun)
        } finally {
            if (held) {
                wants.clear()
                for (const [name, want] of held)
                    if (name != source)
                        wants.set(name, want)
            }
        }
    }
    return inTurn(round)
}

module.exports = { supply: asCaller(supply), inTurn: asCaller(inTurn), keepForFood, arriving, LANDING, GOODS, NEVER_SENDS }
