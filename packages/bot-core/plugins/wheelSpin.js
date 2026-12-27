const optionDefs = [
    { type: "Checkbox", key: "wheelClassic", default: false },
    { type: "Checkbox", key: "wheelAffluence", default: true },
    { type: "Number", key: "wheelMaxTickets", min: 0, max: 1_000_000, step: 1, default: 0 },
    { type: "Number", key: "wheelKeepTickets", min: 0, max: 1_000_000, step: 1, default: 0 },
    { type: "Number", key: "wheelMaxPerDay", min: 0, max: 5000, step: 1, default: 0 },
    { type: "Checkbox", key: "fortuneTeller", default: false },
]

if (require('node:worker_threads').isMainThread)
    return module.exports = { pluginOptions: optionDefs }

const { parentPort } = require("node:worker_threads")
const { events, xtHandler, botConfig, status, sendXT, playerInfo } = require("../ggeBot.js")
const ActionType = require("../actions.json")
const err = require("../err.json")
const { resources } = require("../protocols.js")
const { count } = require("../metrics.js")
const { lognormalDelay } = require("../timing.js")
const { boxMullerRandom, pause, sleep } = require("../pacing.js")
const { ask, chore } = require("../chores.js")
const { prizeText, readPrizes } = require("../prizeNames.js")
const reportStatus = require("../pluginStatus.js").statusReporter(__filename)

/**
 * The two wheels (docs/protocol/wheel.md). `lws {LWET}` spins one: LWET 1 is the Wheel of Unimaginable Affluence, which
 * the 2026-11-21 capture spun, and LWET 0 is the classic Wheel of Fortune, which the client's code sends but no capture
 * shows. `event` is the id the wheel has in the event list, `ticket` the key of its tickets in `resources` and `cost`
 * what a normal spin takes from them (the client's LuckyWheelConst; a Pro mode spin costs ten times as much).
 */
const WHEELS = [
    { name: "classic", option: "wheelClassic", lwet: 0, event: 15, ticket: "luckyWheelTicket", cost: 30 },
    { name: "affluence", option: "wheelAffluence", lwet: 1, event: 89, ticket: "saleDaysLuckyWheelTicket", cost: 1 },
]

const DAY_MS = 24 * 60 * 60_000
/** The client greys the spin button out under 10 seconds left. The list this reads can be minutes old, so keep well clear. */
const END_MARGIN_MS = 60_000
/** The wait after the game confirms a spin, in milliseconds. The confirmation itself takes about 0.4 s. */
const SPIN_GAP_MS = [50, 150]
/** The wait after each spin once the game has refused one, until the bot restarts. */
const SLOW_SPIN_GAP_MS = [4000, 15_000]
/** The runner keeps an account's last 500 log lines, so a wheel at full speed logs its prizes this often, not at each spin. */
const TELL_EVERY_MS = 10_000
/** The first spin comes this long after sign-in, in milliseconds: soon enough for a player who watches for it. */
const FIRST_SPIN_MS = [20_000, 50_000]
/** The same event read from two lists can end a little apart, so a run counts as over only this long after its end. */
const EVENT_OVER_MS = 5 * 60_000
/** What a run reports when its wheels stopped for different reasons: the first of these that applies. */
const STOP_ORDER = ["refused", "proMode", "ticketLimit", "noTickets", "noWheel"]

const pluginOptions = botConfig.plugins[require("path").basename(__filename).slice(0, -3)] ?? {}
const number = (key, fallback) => pluginOptions[key] !== "" && pluginOptions[key] != null && Number.isFinite(Number(pluginOptions[key])) ? Math.max(0, Math.floor(Number(pluginOptions[key]))) : fallback
const checked = key => pluginOptions[key] ?? optionDefs.find(def => def.key == key).default
/** The settings are read at each use, as a save changes them while the bot runs. */
const keep = () => number("wheelKeepTickets", 0)
const maxPerDay = () => number("wheelMaxPerDay", 0)
const maxTickets = () => number("wheelMaxTickets", 0)

/** The Fortune Teller's fortune pays rubies for a chance at more, so it runs only when the player asks for it. */
events.on("eventStart", eventInfo => {
    if (!checked("fortuneTeller") || eventInfo.EID != 117 || eventInfo.FTDC != 1 || playerInfo.rubies < 100)
        return
    console.log("grabbedFortuneTellerFortune")
    sendXT("ftl", JSON.stringify({}))
})

reportStatus("waiting", "statusWheelSpinStarting")

/** What the latest event list says of each wheel event: when it ends and whether Pro mode is on. Gone from the list means not running. */
let listed = new Map()

function noteEvents(list) {
    if (!Array.isArray(list?.E))
        return
    const now = Date.now()
    listed = new Map(list.E.filter(e => WHEELS.some(wheel => wheel.event == e.EID)).map(e => [Number(e.EID), {
        endsAt: Number.isFinite(Number(e.RS)) ? now + Number(e.RS) * 1000 : Infinity,
        pro: Boolean(e.PMA),
    }]))
    for (const [id, { endsAt }] of listed) {
        const run = currentRun(id)
        if (!run || Math.abs(endsAt - run.endsAt) < END_MARGIN_MS)
            continue
        // The game moved the end of the event: the tickets used so far still belong to it.
        saveSpins({ used: { ...status.wheelSpins.used, [id]: { ...run, endsAt } } })
    }
}
xtHandler.on("sei", (list, result) => result == 0 && noteEvents(list))
xtHandler.on("fjf", (obj, result) => result == 0 && noteEvents(obj?.sei))

const today = () => Math.floor(Date.now() / DAY_MS)
/** What the wheel with this event id used in the event that runs now: `{ tickets, endsAt }`, or undefined before its first spin. */
function currentRun(id) {
    const run = status.wheelSpins?.used?.[id]
    return run && run.endsAt + EVENT_OVER_MS > Date.now() ? run : undefined
}
function saveSpins(change) {
    status.wheelSpins = { ...status.wheelSpins, ...change }
    sendSpins()
}
const sendSpins = () => parentPort?.postMessage([ActionType.StatusUser, status])
/**
 * The spins of this UTC day, kept in the bot's status as `wheelSpins` ({ day, count, used }, with `used` the tickets
 * each wheel spent in its latest event, by event id). The runner hands the last report's value to the next run and
 * ggeBot.js seeds the status with it, so a restart hands neither limit back.
 */
const spinsToday = () => {
    const { day, count } = status.wheelSpins ?? {}
    return day === today() && Number.isInteger(count) && count > 0 ? count : 0
}
const spinsLeft = () => maxPerDay() > 0 ? maxPerDay() - spinsToday() : Infinity

/** Why a wheel can't be spun right now, or undefined when it can. */
function blocker(wheel) {
    const event = listed.get(wheel.event)
    if (!event || event.endsAt - Date.now() < END_MARGIN_MS)
        return "noWheel"
    if (event.pro)
        return "proMode"
    if (maxTickets() > 0 && (currentRun(wheel.event)?.tickets ?? 0) + wheel.cost > maxTickets())
        return "ticketLimit"
    const tickets = resources[wheel.ticket]
    if (!Number.isFinite(tickets))
        return "noTickets"
    return tickets - wheel.cost < keep() ? "noTickets" : undefined
}

/** The tickets to keep that the log last gave as the reason no wheel spins, or undefined once one spins. */
let toldKeep
/** The status alone says why a wheel stands still, and players who read the log took it for a fault. */
function tellKept(wheel) {
    if (keep() == 0 || resources[wheel.ticket] < wheel.cost || toldKeep === keep())
        return
    toldKeep = keep()
    console.log("wheelKeepsTickets", toldKeep)
}

/** Whether a wheel that runs has tickets left for a spin that only the tickets to keep forbid. */
const holdsBack = wheels => keep() > 0 && wheels.some(wheel => listed.has(wheel.event) && resources[wheel.ticket] >= wheel.cost)

/** The spins since the log last named their prizes, as `{ wheel, prizes }`. */
let untold = []
let toldAt = 0
/** Names the prizes of the untold spins in the log and hands them to the runner, which keeps what each wheel won. */
function tellSpins() {
    if (untold.length == 0)
        return
    const named = prizeText(untold.flatMap(({ prizes }) => prizes))
    if (named)
        console.log("wheelSpinPrize", named)
    for (const [wheel, spins] of Map.groupBy(untold, ({ wheel }) => wheel)) {
        const won = new Map()
        for (const prize of spins.flatMap(({ prizes }) => prizes)) {
            const { wins = 0, amount = 0 } = won.get(prize.id) ?? {}
            won.set(prize.id, { ...prize, wins: wins + 1, amount: amount + prize.amount })
        }
        parentPort?.postMessage([ActionType.WheelSpun, { wheel: wheel.name, tickets: spins.length * wheel.cost, at: Date.now(), prizes: [...won.values()] }])
    }
    untold = []
    toldAt = Date.now()
    sendSpins()
    reportStatus("running", "statusWheelSpinSpun", { spins: spinsToday() })
}

/** One spin. Resolves to "spun", or to what stopped the wheel: "refused" (any error or silence) or "proMode". */
async function spin(wheel) {
    const { reply, result } = await ask("lws", { LWET: wheel.lwet })
    const outcome = result === undefined ? "no_reply" : result == 0 ? "spun" : "refused"
    count("bot_wheel_spin_total", { wheel: wheel.name, result: outcome })
    if (outcome == "no_reply") {
        console.warn("wheelSpinNoReply")
        return "refused"
    }
    if (outcome == "refused") {
        console.warn("wheelSpinRefused", err[result] ?? result)
        return "refused"
    }
    const used = { tickets: (currentRun(wheel.event)?.tickets ?? 0) + wheel.cost, endsAt: listed.get(wheel.event)?.endsAt ?? Date.now() }
    status.wheelSpins = { ...status.wheelSpins, day: today(), count: spinsToday() + 1, used: { ...status.wheelSpins?.used, [wheel.event]: used } }
    untold.push({ wheel, prizes: readPrizes(reply.R) })
    if (Date.now() - toldAt >= TELL_EVERY_MS)
        tellSpins()
    if (reply.PMA) {
        listed.set(wheel.event, { ...listed.get(wheel.event), pro: true })
        return "proMode"
    }
    return "spun"
}

/** Refusals with no spin between them. */
let refusals = 0
let slowed = false

async function cycle(active) {
    try {
        return await spinWheels(active)
    } finally {
        tellSpins()
    }
}

async function spinWheels(active) {
    /** A wheel the player never set follows its default: the classic wheel stays off until a spin of it is captured. */
    const wanted = WHEELS.filter(wheel => checked(wheel.option))
    if (wanted.length == 0) {
        reportStatus("waiting", "statusWheelSpinBothOff")
        return DAY_MS
    }
    let spun = 0
    const stops = new Set()
    for (const wheel of wanted) {
        while (active() && checked(wheel.option)) {
            if (spinsLeft() <= 0) {
                tellSpins()
                reportStatus("waiting", "statusWheelSpinDayLimit", { limit: maxPerDay() })
                return DAY_MS - Date.now() % DAY_MS + boxMullerRandom(10 * 60_000, 2 * 60 * 60_000)
            }
            const blocked = blocker(wheel)
            if (blocked) {
                if (blocked == "noTickets")
                    tellKept(wheel)
                stops.add(blocked)
                break
            }
            const outcome = await spin(wheel)
            if (outcome == "refused") {
                refusals++
                slowed = true
                stops.add(outcome)
                break
            }
            spun++
            refusals = 0
            toldKeep = undefined
            if (outcome == "proMode") {
                stops.add(outcome)
                break
            }
            await (slowed ? sleep(lognormalDelay(...SLOW_SPIN_GAP_MS)) : pause(...SPIN_GAP_MS))
        }
    }
    if (!active())
        return
    tellSpins()
    const stopped = STOP_ORDER.find(stop => stops.has(stop))
    if (stopped == "ticketLimit")
        reportStatus("waiting", "statusWheelSpinTicketLimit", { limit: maxTickets() })
    else if (stopped == "noTickets" && holdsBack(wanted))
        reportStatus("waiting", "statusWheelSpinNoTickets", { keep: keep() })
    else if (stopped == "noTickets")
        reportStatus("waiting", "statusWheelSpinOutOfTickets")
    else if (spun > 0)
        reportStatus("running", "statusWheelSpinSpun", { spins: spinsToday() })
    else if (stopped == "proMode")
        reportStatus("waiting", "statusWheelSpinProMode")
    else if (stopped == "refused")
        reportStatus("waiting", "statusWheelSpinRefused")
    else
        reportStatus("waiting", "statusWheelSpinNoWheel")
    if (stopped == "refused")
        return refusals > 1 ? boxMullerRandom(60 * 60_000, 90 * 60_000) : boxMullerRandom(2 * 60_000, 3 * 60_000)
    return boxMullerRandom(15 * 60_000, 25 * 60_000)
}

events.once("load", () => {
    const wake = chore("wheelSpin", cycle, boxMullerRandom(...FIRST_SPIN_MS))
    events.once("unload", tellSpins)
    events.on("configModified", () => wake(boxMullerRandom(5000, 10_000)))
})
