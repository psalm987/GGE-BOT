if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: [] }

const { events, xtHandler } = require("../ggeBot.js")
const err = require("../err.json")
const { castles, setCastle, AreaType } = require("../protocols.js")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")

/** The wheelbarrows in front of the main castle, by the game's `RT`: wood, stone and food. */
const CARTS = [0, 1, 2]
const MINUTE = 60_000
/** The wood cart fills every 15 minutes, for about a hundred wood. An hour between visits keeps the bot from moving between castles for that. */
const VISIT_GAP = 60 * MINUTE
const REFUSED_HOLD = 3 * 60 * MINUTE

const mainCastle = () => castles.find(castle => castle.kingdomID == 0 && castle.areaInfo?.type == AreaType.mainCastle)

/** When each cart can be collected, by `RT`. A cart the game has not told of counts as ready. */
const readyAt = new Map()
function noteCarts(rci) {
    for (const { RT, RS } of Array.isArray(rci?.RC) ? rci.RC : [])
        if (Number.isFinite(Number(RS)))
            readyAt.set(Number(RT), Date.now() + Number(RS) * 1000)
}
const isReady = cart => !(readyAt.get(cart) > Date.now())

// A castle's join tells when its carts are full.
xtHandler.on("jaa", (reply, result) => {
    const castle = mainCastle()
    if (result == 0 && castle && reply?.KID == 0 && reply.grc?.AID == castle.id)
        noteCarts(reply.rci)
})

async function collect(active) {
    let amount = 0
    for (const cart of CARTS.filter(isReady)) {
        await pause(1500, 4000)
        if (!active())
            break
        const { reply, result } = await ask("rcc", { RT: cart }, undefined, (reply, result) => result != 0 || Number(reply.RT) == cart)
        if (result !== 0) {
            readyAt.set(cart, Date.now() + REFUSED_HOLD)
            console.warn("cartsRefused", result === undefined ? "TIMED_OUT" : err[result] ?? result)
            continue
        }
        noteCarts(reply.rci)
        if (isReady(cart))
            readyAt.set(cart, Date.now() + VISIT_GAP)
        amount += Number(reply.A) || 0
    }
    if (amount > 0)
        console.log("cartsCollected", amount)
}

async function cycle(active) {
    const castle = mainCastle()
    if (castle && CARTS.some(isReady))
        await setCastle(castle, () => collect(active))
    const next = Math.min(...CARTS.map(cart => readyAt.get(cart) ?? 0)) - Date.now()
    return Math.max(VISIT_GAP, next) + boxMullerRandom(MINUTE, 10 * MINUTE)
}

events.once("load", () => chore("resourceCarts", cycle, boxMullerRandom(3 * MINUTE, 10 * MINUTE)))
