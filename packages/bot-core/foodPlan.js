/**
 * Food manager's decisions, pure: which castles run out of food, which can give some and how much. A Larder is one
 * castle's food as these rules see it, and every rule reads only Larders. The plugin (plugins/foodManager.js) reads the
 * game and sends.
 *
 * @typedef {{ amount: number, at: number }} Arrival Food on its way, and when it lands.
 * @typedef {{
 *   castle: object,
 *   kingdom: number,
 *   food: number,
 *   burn: number,
 *   hoursLeft: number,
 *   room: number,
 * }} Larder
 *   `burn` is the food eaten each hour beyond what the castle grows. `hoursLeft` counts the food that lands before the
 *   castle runs out, and is Infinity when it doesn't lose food. `room` is what it can store beyond all that is on its way.
 * @typedef {{ hungryHours: number, keep: number, donorHours: number, smallest: number, fill: boolean }} Rules
 */
const HOUR = 60 * 60 * 1000

/** `FCR` scales what troops eat, as in feast.js. */
function burnPerHour(p) {
    const share = Number.isFinite(p?.foodConsumptionReductionPercentage) ? p.foodConsumptionReductionPercentage : 1
    return Math.max(0, (Number(p?.FoodConsumptionRate) || 0) * share - (Number(p?.deltaFood) || 0))
}

/** @param {Arrival[]} arrivals @returns {Larder} */
function larderOf(castle, arrivals = [], now = Date.now()) {
    const food = Number(castle.food) || 0
    const burn = burnPerHour(castle.getProductionData)
    let eatable = food
    for (const { amount, at } of [...arrivals].sort((a, b) => a.at - b.at)) {
        if (burn > 0 && now + eatable / burn * HOUR < at)
            break
        eatable += amount
    }
    const coming = arrivals.reduce((sum, { amount }) => sum + amount, 0)
    return {
        castle, kingdom: castle.kingdomID, food, burn,
        hoursLeft: burn > 0 ? eatable / burn : Infinity,
        room: Math.max(0, (Number(castle.getProductionData?.maxAmountFood) || 0) - food - coming),
    }
}

const isHungry = (larder, { hungryHours }) => larder.hoursLeft < hungryHours

/** What should land in the castle: all it can store or, without `fill`, enough for twice the hours it is sent food below. */
function wanted({ burn, hoursLeft, room }, { fill, hungryHours }) {
    return Math.floor(fill ? room : Math.min(room, Math.max(0, burn * (2 * hungryHours - hoursLeft))))
}

/**
 * What a castle can give: its food above `keep` and above what it eats in `donorHours`. It keeps at least the hours a
 * castle is sent food below, or giving would make it the next to run out.
 */
function spare({ food, burn }, { keep, donorHours, hungryHours }) {
    return Math.max(0, Math.floor(food - Math.max(keep, burn * Math.max(donorHours, hungryHours))))
}

/**
 * The castle to send from and the amount that leaves it, or undefined when none can give `smallest`. `share` is the
 * part of a send that arrives and `limit` the most a castle can send at once. The castle that can send the most of what
 * is wanted goes first, then one that doesn't lose food, then the one with the most to spare.
 * @param {Larder} hungry
 * @param {Larder[]} donors
 * @param {Rules} rules
 */
function pickDonor(hungry, donors, rules, { share = 1, limit = () => Infinity } = {}) {
    const leaving = Math.min(Math.ceil(wanted(hungry, rules) / share), Math.floor(hungry.room / share))
    const [best] = donors
        .filter(donor => donor.castle !== hungry.castle)
        .map(donor => ({ donor, spare: spare(donor, rules) }))
        .map(offer => ({ ...offer, amount: Math.min(leaving, offer.spare, limit(offer.donor.castle)) }))
        .filter(({ amount }) => amount >= rules.smallest)
        .sort((a, b) => b.amount - a.amount || Number(a.donor.burn > 0) - Number(b.donor.burn > 0) || b.spare - a.spare)
    return best && { from: best.donor.castle, amount: best.amount }
}

module.exports = { larderOf, isHungry, wanted, spare, pickDonor }
