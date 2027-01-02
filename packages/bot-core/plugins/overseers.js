const { SERVICES, nameKey, reasonKey, readSettings, isDue, decide, spentToday, dayEndsAt, addSpend } = require("../overseers.js")

const heading = key => ({ type: "Label", key })
const CATEGORY_HEADINGS = { production: "overseerCategoryProduction", other: "overseerCategoryOther", globalEffect: "overseerCategoryGlobalEffect" }
const optionDefs = [
    { type: "Checkbox", key: "master", default: false },
    { type: "Checkbox", key: "logOnly", default: true },
    { type: "Number", key: "checkEvery", min: 5, max: 720, unit: "minutes", default: 30 },
    { type: "Number", key: "dailyRubies", min: 0, max: 1_000_000, step: 500, unit: "rubies", default: 5000 },
    { type: "Number", key: "keepRubies", min: 0, max: 100_000_000, step: 1000, unit: "rubies", default: 50_000 },
    ...SERVICES.flatMap(({ id, category, renews = true }, index) => [
        ...CATEGORY_HEADINGS[category] && SERVICES[index - 1].category != category ? [heading(CATEGORY_HEADINGS[category])] : [],
        heading(nameKey(id)),
        { type: "Checkbox", key: `${id}Auto`, default: false },
        ...renews ? [{ type: "Number", key: `${id}Below`, min: 0, max: 720, unit: "hours", default: 24 }] : [],
        { type: "Number", key: `${id}MaxPrice`, min: 0, max: 1_000_000, step: 100, unit: "rubies" },
    ]),
]

if (require("node:worker_threads").isMainThread)
    return module.exports = { pluginOptions: optionDefs }

const path = require("node:path")
const { parentPort } = require("node:worker_threads")
const { events, botConfig, playerInfo, status } = require("../ggeBot.js")
const ActionType = require("../actions.json")
const err = require("../err.json")
const { ask, chore } = require("../chores.js")
const { boxMullerRandom, pause } = require("../pacing.js")
const { askSpend } = require("../rubySpend.js")
const { statusReporter, reportAction } = require("../pluginStatus.js")
const { pluginMemory } = require("../pluginMemory.js")
const kingsMarket = require("../overseersProtocol.js")
const globalEffects = require("../globalEffectsProtocol.js")
const sources = [kingsMarket, globalEffects]

/** The King's Market and the Global Effect Buff event, read through one protocol. Each buys only its own services. */
const protocol = {
    async readState(ask) {
        const reads = []
        for (const source of sources)
            reads.push(await source.readState(ask))
        const known = reads.filter(Boolean)
        return known.length ? new Map(known.flatMap(read => [...read])) : undefined
    },
    async readOffers(ask) {
        const reads = []
        for (const source of sources)
            reads.push(await source.readOffers(ask))
        return new Map(reads.flatMap(read => [...read ?? []]))
    },
    hire: (setting, offer) => (globalEffects.serves(setting.id) ? globalEffects : kingsMarket).hire(setting, offer),
}

const MINUTE = 60_000
const HISTORY_MAX = 30
const ERROR_COOLDOWN = 15 * MINUTE
const MAX_COOLDOWN = 6 * 60 * MINUTE
const UNCERTAIN_COOLDOWN = 30 * MINUTE
const MAX_UNCONFIRMED_IN_A_ROW = 2

const settings = readSettings(botConfig.plugins[path.basename(__filename, ".js")])
const reportStatus = statusReporter(__filename)
const memory = pluginMemory(__filename)

const byId = new Map(SERVICES.map(service => [service.id, service]))
const OUTCOMES = new Set(["bought", "wouldBuy", "skipped", "refused", "notVerified"])
const isCount = (value, min = 0) => Number.isInteger(value) && value >= min

function readKeptEntry(entry) {
    return byId.has(entry?.id) && isCount(entry.at) && OUTCOMES.has(entry.outcome) && isCount(entry.price ?? 0)
        ? { at: entry.at, id: entry.id, outcome: entry.outcome, reason: entry.reason ?? null, price: entry.price ?? null, discount: entry.discount ?? null }
        : undefined
}

const kept = memory.get("history")
let history = (Array.isArray(kept) ? kept.map(readKeptEntry).filter(Boolean) : []).slice(-HISTORY_MAX)
let ledger = memory.get("ledger")

function cleanState(raw) {
    if (typeof raw?.active != "boolean")
        return undefined
    return { active: raw.active, secondsLeft: Number.isFinite(raw.secondsLeft) && raw.secondsLeft >= 0 ? raw.secondsLeft : null }
}

function cleanOffer(raw) {
    if (!isCount(raw?.price, 1))
        return undefined
    return {
        price: raw.price,
        seconds: isCount(raw.seconds, 1) ? raw.seconds : null,
        discount: isCount(raw.discount) && raw.discount <= 100 ? raw.discount : null,
    }
}

const states = new Map()
const offers = new Map()
const cooldowns = new Map()
const unverified = new Map()
let checkedAt = null
let nextCheckAt = null

const said = new Map()
function logOnChange(key, level, ...parts) {
    const text = JSON.stringify(parts)
    if (said.get(key) === text)
        return
    said.set(key, text)
    console[level](...parts)
}

const lastBoughtAt = () => history.findLast(entry => entry.outcome == "bought")?.at ?? null

function card() {
    const now = Date.now()
    return {
        logOnly: settings.logOnly,
        master: settings.master,
        checkedAt,
        nextCheckAt,
        lastBoughtAt: lastBoughtAt(),
        spentToday: spentToday(ledger, now),
        spentResetsAt: dayEndsAt(now),
        dailyRubies: settings.dailyRubies,
        services: settings.services.map(setting => {
            const state = states.get(setting.id)
            return {
                id: setting.id, enabled: setting.auto, due: state ? isDue(setting, state) ?? null : null,
                active: state?.active ?? null,
                endsAt: state?.active && state.secondsLeft !== null ? Math.round(state.at + state.secondsLeft * 1000) : null,
                offer: offers.get(setting.id) ?? null,
            }
        }),
        history,
    }
}

function postCard() {
    status.overseers = card()
    parentPort.postMessage([ActionType.StatusUser, status])
}

function record(id, outcome, reason, price = null, discount = null) {
    const last = history.findLast(entry => entry.id == id)
    if (outcome != "bought" && last && last.outcome == outcome && last.reason == reason && last.price == price && last.discount == discount)
        return
    history = [...history, { at: Date.now(), id, outcome, reason, price, discount }].slice(-HISTORY_MAX)
    memory.set("history", history)
}

const discountText = discount => discount > 0 ? [` -${discount}%`] : []
const errorName = result => err[result] ?? String(result)

function holdOff(id, delayMs, failed) {
    const failures = (cooldowns.get(id)?.failures ?? 0) + (failed ? 1 : 0)
    cooldowns.set(id, { until: Date.now() + Math.min(MAX_COOLDOWN, delayMs * 2 ** Math.max(0, failures - 1)), failures })
}

function notVerified(id) {
    unverified.set(id, (unverified.get(id) ?? 0) + 1)
    holdOff(id, UNCERTAIN_COOLDOWN, true)
}

function skipped(setting, reason, price) {
    record(setting.id, "skipped", reason, price ?? null)
    logOnChange(`skip:${setting.id}`, "log", "overseersSkipped", nameKey(setting.id), ": ", reasonKey(reason), ...price ? [" (", price, ")"] : [])
}

function wouldBuy(setting, reason, offer) {
    record(setting.id, "wouldBuy", reason, offer.price, offer.discount)
    const key = reason == "logOnly" ? "overseersWouldBuyLogOnly" : "overseersWouldBuyUnconfirmed"
    logOnChange(`skip:${setting.id}`, "log", key, nameKey(setting.id), " ", offer.price, ...discountText(offer.discount))
}

const tookEffect = (before, after) => Boolean(after?.active) && (!before.active || after.secondsLeft > before.secondsLeft)

async function buy(setting, offer, state, request, active) {
    const none = { spent: 0, ok: false }
    await pause(3000, 8000)
    if (!active())
        return none
    const fresh = cleanOffer((await protocol.readOffers(ask))?.get(setting.id))
    if (!fresh || fresh.price !== offer.price) {
        skipped(setting, fresh ? "priceChanged" : "offerMissing", fresh?.price)
        return none
    }

    ledger = addSpend(ledger, Date.now(), offer.price)
    memory.set("ledger", ledger)
    const { result } = await askSpend(request.cmd, request.params, offer.price)
    if (result === undefined) {
        record(setting.id, "notVerified", "noReply", offer.price, offer.discount)
        console.warn("overseersNotVerified", nameKey(setting.id))
        notVerified(setting.id)
        return { spent: offer.price, ok: false }
    }
    if (result !== 0) {
        ledger = addSpend(ledger, Date.now(), -offer.price)
        memory.set("ledger", ledger)
        record(setting.id, "refused", "refused", offer.price, offer.discount)
        console.warn("overseersRefused", nameKey(setting.id), ": ", errorName(result))
        holdOff(setting.id, ERROR_COOLDOWN, true)
        return none
    }

    await pause(3000, 6000)
    const after = cleanState((await protocol.readState(ask))?.get(setting.id))
    if (!tookEffect(state, after)) {
        record(setting.id, "notVerified", "notVerified", offer.price, offer.discount)
        console.warn("overseersNotVerified", nameKey(setting.id))
        notVerified(setting.id)
        return { spent: offer.price, ok: false }
    }
    states.set(setting.id, { ...after, at: Date.now() })
    cooldowns.delete(setting.id)
    unverified.delete(setting.id)
    record(setting.id, "bought", null, offer.price, offer.discount)
    reportAction(__filename, "bought", { shop: "overseer", plugin: null, item: nameKey(setting.id), amount: 1, cost: offer.price })
    console.log("overseersBought", nameKey(setting.id), " ", offer.price, ...discountText(offer.discount), " ", Math.round(after.secondsLeft / 360) / 10)
    return { spent: offer.price, ok: true }
}

async function check(active) {
    checkedAt = Date.now()
    const read = await protocol.readState(ask)
    if (!active())
        return 0
    const wanted = settings.services.filter(setting => setting.auto)
    for (const setting of wanted) {
        const state = cleanState(read?.get(setting.id))
        if (state)
            states.set(setting.id, { ...state, at: checkedAt })
        else
            states.delete(setting.id)
    }
    const needOffers = wanted.some(setting => isDue(setting, states.get(setting.id)) === true && !(cooldowns.get(setting.id)?.until > Date.now()))
    const market = needOffers ? await protocol.readOffers(ask) : undefined
    if (!active())
        return 0
    for (const setting of wanted) {
        const offer = cleanOffer(market?.get(setting.id))
        if (offer)
            offers.set(setting.id, offer)
        else
            offers.delete(setting.id)
    }

    let rubies = Number(playerInfo.rubies)
    let bought = 0
    let written = 0
    for (const setting of wanted) {
        if (!active())
            return bought
        const state = states.get(setting.id)
        const held = cooldowns.get(setting.id)
        if (isDue(setting, state) === true && held?.until > Date.now()) {
            skipped(setting, "cooldown")
            continue
        }
        if (isDue(setting, state) === true && (unverified.get(setting.id) ?? 0) >= MAX_UNCONFIRMED_IN_A_ROW) {
            skipped(setting, "notVerified")
            continue
        }
        const verdict = decide({ setting, settings, state, offer: offers.get(setting.id), rubies, spent: spentToday(ledger, Date.now()) + written })
        if (verdict.action == "skip") {
            const eventOff = verdict.reason == "offerMissing" && globalEffects.serves(setting.id) && !globalEffects.onSale()
            if (verdict.reason != "notDue")
                skipped(setting, eventOff ? "eventOff" : verdict.reason, verdict.price)
            continue
        }
        const request = settings.logOnly ? undefined : protocol.hire(setting, offers.get(setting.id))
        if (!request) {
            wouldBuy(setting, settings.logOnly ? "logOnly" : "unconfirmed", verdict)
            rubies -= verdict.price
            written += verdict.price
            continue
        }
        const { spent, ok } = await buy(setting, verdict, state, request, active)
        rubies -= spent
        if (ok)
            bought++
    }
    return bought
}

async function cycle(active) {
    const bought = await check(active)
    if (!active())
        return
    const delay = Math.round(boxMullerRandom(settings.checkEveryMinutes * MINUTE * 0.9, settings.checkEveryMinutes * MINUTE * 1.1))
    nextCheckAt = Date.now() + delay
    if (bought > 0)
        reportStatus("running", "statusOverseersBought", { count: bought })
    else
        reportStatus("waiting", settings.logOnly ? "statusOverseersLogOnly" : "statusOverseersChecked")
    postCard()
    return delay
}

reportStatus("waiting", "statusOverseersStarting")

events.once("load", () => {
    if (!settings.master) {
        reportStatus("stopped", "statusOverseersOff")
        return postCard()
    }
    if (!settings.services.some(setting => setting.auto)) {
        reportStatus("waiting", "statusOverseersNoServices")
        return postCard()
    }
    postCard()
    chore("overseers", cycle, boxMullerRandom(2 * MINUTE, 6 * MINUTE))
})
