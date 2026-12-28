const SERVICES = [
    { id: "marauder", category: "marauder", name: "overseerNameMarauder" },
    { id: "food", category: "production", name: "overseerNameFood" },
    { id: "stone", category: "production", name: "overseerNameStone" },
    { id: "wood", category: "production", name: "overseerNameWood" },
    { id: "mead", category: "production", name: "overseerNameMead" },
    { id: "beef", category: "production", name: "overseerNameBeef" },
    { id: "honey", category: "production", name: "overseerNameHoney" },
    { id: "taxCollector", category: "other", name: "overseerNameTaxCollector" },
    { id: "drillInstructor", category: "other", name: "overseerNameDrillInstructor" },
    // A boost lasts until the global effects end and can't be renewed, so it has no "renew below" setting.
    { id: "speedBoost", category: "globalEffect", name: "overseerNameSpeedBoost", renews: false },
]

const nameKey = id => SERVICES.find(service => service.id == id).name
const REASONS = {
    notDue: "overseerReasonNotDue", stateUnknown: "overseerReasonStateUnknown", offerMissing: "overseerReasonOfferMissing", eventOff: "overseerReasonEventOff", overCap: "overseerReasonOverCap",
    belowFloor: "overseerReasonBelowFloor", unknownBalance: "overseerReasonUnknownBalance", overDaily: "overseerReasonOverDaily",
    priceChanged: "overseerReasonPriceChanged", cooldown: "overseerReasonCooldown", logOnly: "overseerReasonLogOnly",
    unconfirmed: "overseerReasonUnconfirmed", refused: "overseerReasonRefused", noReply: "overseerReasonNoReply", notVerified: "overseerReasonNotVerified",
}
const reasonKey = reason => REASONS[reason]

const DEFAULTS = { checkEveryMinutes: 30, dailyRubies: 5000, keepRubies: 50_000, belowHours: 24 }

const whole = (value, fallback, min = 0) => {
    const number = typeof value == "string" && value.trim() == "" ? NaN : Number(value)
    return value !== null && value !== undefined && Number.isFinite(number) && number >= min ? Math.floor(number) : fallback
}

function readSettings(options) {
    const read = options ?? {}
    return {
        master: read.master === true,
        logOnly: read.logOnly !== false,
        checkEveryMinutes: Math.max(5, whole(read.checkEvery, DEFAULTS.checkEveryMinutes)),
        dailyRubies: whole(read.dailyRubies, DEFAULTS.dailyRubies),
        keepRubies: whole(read.keepRubies, DEFAULTS.keepRubies),
        services: SERVICES.map(({ id, category, renews = true }) => ({
            id, category,
            auto: read[`${id}Auto`] === true,
            belowHours: renews ? whole(read[`${id}Below`], DEFAULTS.belowHours) : 0,
            maxPrice: whole(read[`${id}MaxPrice`], 0),
        })),
    }
}

function isDue(setting, state) {
    const known = state && typeof state.active == "boolean" && (!state.active || Number.isFinite(state.secondsLeft))
    if (!known)
        return undefined
    return !state.active || state.secondsLeft < setting.belowHours * 3600
}

const skip = (reason, price) => price === undefined ? { action: "skip", reason } : { action: "skip", reason, price }

function decide({ setting, settings, state, offer, rubies, spent }) {
    const due = isDue(setting, state)
    if (due === undefined)
        return skip("stateUnknown")
    if (!due)
        return skip("notDue")
    const price = offer?.price
    if (!Number.isInteger(price) || price <= 0)
        return skip("offerMissing")
    if (setting.maxPrice > 0 && price > setting.maxPrice)
        return skip("overCap", price)
    if (!Number.isFinite(rubies))
        return skip("unknownBalance", price)
    if (rubies - price < settings.keepRubies)
        return skip("belowFloor", price)
    if (spent + price > settings.dailyRubies)
        return skip("overDaily", price)
    return { action: "buy", price, seconds: offer.seconds ?? null, discount: offer.discount ?? null }
}

const dayOf = now => new Date(now).toISOString().slice(0, 10)

function spentToday(ledger, now) {
    return ledger?.day === dayOf(now) && Number.isFinite(ledger.spent) && ledger.spent > 0 ? ledger.spent : 0
}

function dayEndsAt(now) {
    const day = new Date(now)
    return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1)
}

function addSpend(ledger, now, rubies) {
    return { day: dayOf(now), spent: Math.max(0, spentToday(ledger, now) + rubies) }
}

module.exports = { SERVICES, DEFAULTS, nameKey, reasonKey, readSettings, isDue, decide, spentToday, dayEndsAt, addSpend }
