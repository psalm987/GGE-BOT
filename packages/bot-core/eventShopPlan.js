const { SHOPS: TABLE, trusts, tabOf } = require("./shopTable.js")
const { priceFieldOf } = require("./shopView.js")

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR

const RULES = ["atStart", "beforeEnd", "currencyReaches", "weekly", "byHand"]
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]

const CATCH_UP_MS = DAY
const CURRENCY_GAP_MS = 30 * MINUTE
const SAME_EVENT_MS = 15 * MINUTE
/** A package is refilled at most this often, so troops that never show up in the castle can't drain the currency. */
const REFILL_GAP_MS = 30 * MINUTE

/**
 * The shops the event-shop plugins buy from, by shop id: each is the tab of the shop table its plugin automates.
 * `command` is what a purchase sends, and is undefined unless the tab is trusted for automation.
 */
const SHOPS = Object.fromEntries(Object.entries(TABLE).filter(([, shop]) => shop.automation).map(([id, shop]) => {
    const tab = tabOf(id, shop.automation.tab)
    return [id, {
        plugin: shop.automation.plugin, label: shop.label, events: [tab.event], priceField: priceFieldOf(tab.currency), currency: tab.currency,
        command: trusts(tab, "automation") ? { BT: tab.BT, TID: tab.TID, KID: 0 } : undefined,
    }]
}))

const row = (key, type, rest) => ({ key, type, ...rest })
function optionDefs() {
    const rule = idx => ({ showWhen: { key: "shopRule", in: [idx] } })
    return [
        { type: "Select", key: "shopRule", selection: ["shopRuleAtStart", "shopRuleBeforeEnd", "shopRuleCurrency", "shopRuleWeekly", "shopRuleByHand"], default: 0 },
        { type: "Number", key: "shopMinutesBefore", min: 1, max: 10_080, unit: "minutes", default: 30, ...rule(1), advanced: true },
        { type: "Number", key: "shopCurrencyAt", min: 1, max: 2_000_000_000, step: 1000, default: 10_000, ...rule(2), advanced: true },
        { type: "Select", key: "shopDay", selection: DAYS.map(day => `shopDay${day[0].toUpperCase()}${day.slice(1)}`), default: 0, ...rule(3), advanced: true },
        { type: "Number", key: "shopHour", min: 0, max: 23, default: 10, ...rule(3), advanced: true },
        { type: "Number", key: "shopUtcOffset", min: -12, max: 14, step: 0.5, default: 0, ...rule(3), advanced: true },
        {
            type: "Rows", key: "shopPackages", default: [],
            columns: [row("shopPackage", "number", { min: 1, max: 99_999_999 }), row("shopMost", "number", { min: 1, max: 1000, default: 1 })],
        },
        {
            type: "Rows", key: "shopRefills", default: [],
            columns: [
                row("shopPackage", "number", { min: 1, max: 99_999_999 }),
                row("shopBelow", "number", { min: 1, max: 2_000_000_000, default: 100 }),
                row("shopPacks", "number", { min: 1, max: 99, default: 1 }),
            ],
        },
        { type: "Number", key: "shopFloor", min: 0, max: 2_000_000_000, step: 1000, default: 0, advanced: true },
        { type: "Number", key: "shopCap", min: 0, max: 2_000_000_000, step: 1000, default: 0, advanced: true },
        { type: "Checkbox", key: "shopLogOnly", default: true },
    ]
}

const whole = (value, fallback) => value !== "" && value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : fallback

function readSettings(options = {}) {
    const rule = RULES[whole(options.shopRule, 0)] ?? RULES[0]
    return {
        rule,
        minutesBefore: Math.max(1, whole(options.shopMinutesBefore, 30)),
        currencyAt: whole(options.shopCurrencyAt, 0),
        day: Math.min(6, Math.max(0, whole(options.shopDay, 0))),
        hour: Math.min(23, Math.max(0, whole(options.shopHour, 10))),
        utcOffset: Math.min(14, Math.max(-12, Math.round(whole(options.shopUtcOffset, 0) * 2) / 2)),
        floor: Math.max(0, whole(options.shopFloor, 0)),
        cap: Math.max(0, whole(options.shopCap, 0)),
        list: readList(options.shopPackages),
        refills: readRefills(options.shopRefills),
        logOnly: logOnly(options),
    }
}

const logOnly = options => options?.shopLogOnly !== false

const readList = rows => (Array.isArray(rows) ? rows : [])
    .map(r => ({ pid: Number(r?.shopPackage), most: Math.max(1, Math.floor(Number(r?.shopMost)) || 1) }))
    .filter(r => Number.isInteger(r.pid) && r.pid > 0)

const readRefills = rows => (Array.isArray(rows) ? rows : [])
    .map(r => ({ pid: Number(r?.shopPackage), below: Math.floor(Number(r?.shopBelow)) || 0, packs: Math.min(99, Math.max(1, Math.floor(Number(r?.shopPacks)) || 1)) }))
    .filter(r => Number.isInteger(r.pid) && r.pid > 0 && r.below > 0)

/**
 * The refill rows to buy now, as rows of a pass: each whose stock (`have(pid)`, undefined when the package holds no troop
 * or tool) is below its amount and that wasn't refilled in the last `REFILL_GAP_MS`.
 */
function refillsDue(refills, ledger, now, have) {
    return refills
        .filter(({ pid, below }) => have(pid) < below && now - (Number(ledger.refilledAt?.[pid]) || 0) >= REFILL_GAP_MS)
        .map(({ pid, packs }) => ({ pid, most: packs, refill: true }))
}

const markRefill = (ledger, pid, now, spent) => ({ ...ledger, spent: ledger.spent + spent, refilledAt: { ...ledger.refilledAt, [pid]: now } })

function lastSlot(now, day, hour, utcOffset) {
    const shifted = now + utcOffset * HOUR
    const d = new Date(shifted)
    const today = (d.getUTCDay() + 6) % 7
    let slot = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour) - ((today - day + 7) % 7) * DAY
    if (slot > shifted)
        slot -= 7 * DAY
    return slot - utcOffset * HOUR
}

function ledgerFor(kept, endsAt) {
    if (kept && Math.abs(Number(kept.endsAt) - endsAt) <= SAME_EVENT_MS)
        return { ...kept }
    return { endsAt, spent: 0, startDone: false, endDone: false, lastPassAt: Number(kept?.lastPassAt) || 0, weeklySlot: Number(kept?.weeklySlot) || 0 }
}

function markPass(ledger, { rule, now, spent, slot }) {
    return {
        ...ledger,
        spent: ledger.spent + spent,
        lastPassAt: now,
        ...(rule == "atStart" && { startDone: true }),
        ...(rule == "beforeEnd" && { endDone: true }),
        ...(rule == "weekly" && { weeklySlot: slot }),
    }
}

function due(settings, ledger, now, { balance, handRan } = {}) {
    switch (settings.rule) {
        case "atStart":
            return !ledger.startDone
        case "beforeEnd":
            return !ledger.endDone && ledger.endsAt - now <= settings.minutesBefore * MINUTE
        case "currencyReaches":
            return settings.currencyAt > 0 && Number.isFinite(balance) && balance >= settings.currencyAt && now - ledger.lastPassAt >= CURRENCY_GAP_MS
        case "weekly": {
            const slot = lastSlot(now, settings.day, settings.hour, settings.utcOffset)
            return ledger.weeklySlot < slot && now - slot <= CATCH_UP_MS
        }
        case "byHand":
            return !handRan
    }
    return false
}

function planPass(list, reading, { floor, cap, spent }) {
    const orders = [], skipped = []
    let balance = reading.balance
    let capLeft = cap > 0 ? cap - spent : Infinity
    for (const { pid, most, refill } of list) {
        const pack = reading.packages.get(pid)
        const skip = reason => skipped.push({ pid, reason })
        if (!pack)
            skip("unknown")
        else if (pack.soldOut)
            skip("soldOut")
        else if (!pack.listed)
            skip("notListed")
        else if (!(pack.price > 0))
            skip("unpriced")
        else if (!Number.isFinite(balance))
            skip("noBalance")
        else {
            const room = Math.floor((balance - floor) / pack.price)
            const allowed = Math.floor(capLeft / pack.price)
            const amount = Math.min(most, pack.perClick, room, allowed)
            if (amount > 0) {
                orders.push({ pid, amount, cost: amount * pack.price, ...refill && { refill } })
                balance -= amount * pack.price
                capLeft -= amount * pack.price
            } else
                skip(allowed < 1 && room >= 1 ? "cap" : "floor")
        }
    }
    return { orders, skipped }
}

module.exports = { RULES, DAYS, SHOPS, REFILL_GAP_MS, optionDefs, readSettings, readList, readRefills, refillsDue, markRefill, logOnly, lastSlot, ledgerFor, markPass, due, planPass }
