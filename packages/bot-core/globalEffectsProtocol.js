/**
 * The boosts of the Global Effect Buff event (612) that the Overseers module buys, in the same shape as
 * overseersProtocol.js: `readState`, `readOffers` and `hire`. Read from the game client (docs/protocol/global-effects.md),
 * not yet from a live trace.
 *
 * - The event's `sei` entry lists each boost it sells in `GEB` as `{ GEID, C2, BV }`: the global effect, its price in
 *   rubies and how much it adds.
 * - `bie` (alone, and as `bie` in the login's `gbd`) lists the effects the player has boosted in `GE`.
 * - `agb {GEID}` buys a boost. The client reads nothing from the reply but its result.
 * - A boost lasts until the Global Effects event (610) ends.
 */
const { xtHandler } = require("./ggeBot.js")
const { loadItem } = require("./paths.js")

const GLOBAL_EFFECTS = 610
const BOOSTER = 612
/** Each service's global effect, by its name in globalEffects.json. */
const EFFECT_NAMES = { speedBoost: "SpeedBoost" }
const effectIds = new Map(Object.entries(EFFECT_NAMES).map(([service, name]) =>
    [service, new Set(loadItem("globalEffects").filter(row => row.name == name).map(row => Number(row.globalEffectID)))]))

const listed = new Map()
let boosted
let asked

function takeList(list, result) {
    if (Number(result) != 0)
        return
    for (const entry of list?.E ?? [])
        if ([GLOBAL_EFFECTS, BOOSTER].includes(Number(entry.EID)))
            listed.set(Number(entry.EID), { entry, at: Date.now() })
}
const takeBoosts = bie => {
    if (Array.isArray(bie?.GE))
        boosted = new Set(bie.GE.map(Number))
}
xtHandler.on("sei", takeList)
xtHandler.on("fjf", (obj, result) => takeList(obj?.sei, result))
xtHandler.on("bie", (obj, result) => Number(result) == 0 && takeBoosts(obj))
xtHandler.on("gbd", (obj, result) => Number(result) == 0 && takeBoosts(obj?.bie))
// The game may say no more than the result, so a purchase it accepts counts as boosted until its next `bie`.
xtHandler.on("agb", (_, result) => {
    if (Number(result) == 0 && asked !== undefined)
        boosted?.add(asked)
    asked = undefined
})

/** Seconds until event `id` ends as its last list put it, or undefined once it has ended or was never listed. */
function secondsLeft(id) {
    const seen = listed.get(id)
    const left = seen && Number(seen.entry.RS) - (Date.now() - seen.at) / 1000
    return left > 0 ? Math.floor(left) : undefined
}
const endsIn = () => secondsLeft(GLOBAL_EFFECTS) ?? secondsLeft(BOOSTER)
const sold = service => secondsLeft(BOOSTER) && listed.get(BOOSTER).entry.GEB?.find?.(boost => effectIds.get(service).has(Number(boost.GEID)))

module.exports = {
    serves: service => Object.hasOwn(EFFECT_NAMES, service),
    /** Whether the event that sells the boosts runs, as the game's last event list has it. */
    onSale: () => secondsLeft(BOOSTER) !== undefined,
    async readState() {
        if (!boosted)
            return undefined
        return new Map([...effectIds].map(([service, ids]) => {
            const active = [...ids].some(id => boosted.has(id))
            return [service, { active, secondsLeft: active ? endsIn() ?? 0 : null }]
        }))
    },
    async readOffers() {
        const offers = new Map()
        for (const service of effectIds.keys()) {
            const boost = sold(service)
            if (boost && Number.isInteger(Number(boost.C2)) && Number(boost.C2) > 0)
                offers.set(service, { price: Number(boost.C2), seconds: endsIn() ?? null, discount: null })
        }
        return offers
    },
    hire(setting) {
        const boost = Object.hasOwn(EFFECT_NAMES, setting.id) ? sold(setting.id) : undefined
        if (!boost)
            return undefined
        asked = Number(boost.GEID)
        return { cmd: "agb", params: { GEID: asked } }
    },
}
