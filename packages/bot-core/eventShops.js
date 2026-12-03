const path = require("node:path")
const err = require("./err.json")
const { botConfig, events } = require("./ggeBot.js")
const { resources, activeEvent, setCastle, shopTurn } = require("./protocols.js")
const { ask, chore } = require("./chores.js")
const { boxMullerRandom, pause } = require("./pacing.js")
const eventGate = require("./eventGate.js")
const { mainCastle } = require("./armourer.js")
const { statusReporter, reportAction } = require("./pluginStatus.js")
const { pluginMemory } = require("./pluginMemory.js")
const plan = require("./eventShopPlan.js")
const loadItem = require("./paths.js").loadItem

const MINUTE = 60_000
const PACKAGE_CLOSED = ["PACKAGE_MAX_BUY_REACHED", "PACKAGE_NOT_IN_EVENT", "PACKAGE_NOT_FOUND"]
const HISTORY_KEPT = 15
const GUESSED_LENGTH = 7 * 24 * 60 * MINUTE
const LOOK_EVERY = [4 * MINUTE, 6 * MINUTE]

const SKIP_KEY = {
    unknown: "eventShopsSkipUnknown", soldOut: "eventShopsSkipSoldOut", notListed: "eventShopsSkipNotListed",
    unpriced: "eventShopsSkipUnpriced", noBalance: "eventShopsSkipNoBalance", floor: "eventShopsSkipFloor", cap: "eventShopsSkipCap",
}

function start(filename, shopKey) {
    const shop = plan.SHOPS[shopKey]
    const name = path.basename(filename, ".js")
    const readNow = () => plan.readSettings(botConfig.plugins[name])
    const reportStatus = statusReporter(filename)
    const memory = pluginMemory(filename)
    reportStatus("waiting", "statusEventShopsStarting")

    const packages = new Map(loadItem("packages").map(pack => [Number(pack.packageID), pack]))
    const soldOut = new Set()
    let soldOutFor, handRan = false, said, lastPass

    const once = (key, level, ...parts) => {
        if (said === key)
            return
        said = key
        console[level](...parts)
    }

    /** When each event entry of a list was first seen (ms): `RS` counts down from then, so the end is that plus `RS`. */
    const seenAt = new WeakMap()
    const stamp = entry => seenAt.get(entry) ?? seenAt.set(entry, Date.now()).get(entry)
    events.on("eventStart", entry => stamp(entry))

    /**
     * With no time left in the entry, the event is taken to end a week after it was first seen. That first sight is
     * kept in memory, so a restart guesses the same end and the ledger of the event survives it.
     */
    function guessedEnd(id, entry) {
        const seen = memory.get("seen") ?? {}
        const first = Number(seen[id])
        if (first > 0 && first + GUESSED_LENGTH > Date.now())
            return first + GUESSED_LENGTH
        memory.set("seen", { ...seen, [id]: stamp(entry) })
        return stamp(entry) + GUESSED_LENGTH
    }

    function openEvent() {
        for (const id of shop.events) {
            const entry = activeEvent(id)
            if (entry)
                return { entry, endsAt: Number(entry.RS) > 0 ? stamp(entry) + Number(entry.RS) * 1000 : guessedEnd(id, entry) }
        }
        if (memory.get("seen"))
            memory.set("seen", null)
    }

    function read(entry, settings) {
        const live = entry.PIDS === undefined ? undefined : (Array.isArray(entry.PIDS) ? entry.PIDS : String(entry.PIDS).split(",")).map(Number)
        const pack = new Map()
        for (const { pid } of settings.list) {
            const row = packages.get(pid)
            if (!row)
                continue
            const price = shop.priceField ? Number(row[shop.priceField]) : undefined
            pack.set(pid, {
                price: price > 0 ? price : undefined, listed: live ? live.includes(pid) : true,
                perClick: Number(row.maxBuyPerClick) > 0 ? Number(row.maxBuyPerClick) : Infinity, soldOut: soldOut.has(pid),
            })
        }
        const balance = shop.currency ? Number(resources[shop.currency]) : NaN
        return { balance: Number.isFinite(balance) ? balance : undefined, packages: pack }
    }

    const orderOf = ({ pid, amount }) => ({
        PID: pid, BT: shop.command.BT, TID: shop.command.TID, AMT: amount, KID: shop.command.KID, AID: -1, PC2: -1, BA: 0, PWR: 0, _PO: -1,
    })

    /**
     * Opens the shop once in the kingdom's main castle, as the client does, then buys the orders one after another.
     * `done(planned)` runs after each purchase the game accepted. Stops when `active()` turns false.
     */
    async function buyAll(orders, active, done) {
        const castle = mainCastle(shop.command.KID)
        if (!castle) {
            console.warn("eventShopsNoCastle", shop.command.KID)
            return
        }
        const ours = order => (reply, result) => result != 0 || reply.grc?.KID === undefined || reply.grc.KID == order.KID
        const refuse = (order, result) =>
            console.warn("eventShopsRefused", JSON.stringify(order), " ", result === undefined ? "TIMED_OUT" : err[result] ?? result)
        await setCastle(castle, () => shopTurn(async () => {
            try {
                for (const cmd of shop.command.open)
                    await ask(cmd, { CID: castle.id, KID: shop.command.KID })
            } catch (error) {
                return refuse(orderOf(orders[0]), String(error?.message ?? error))
            }
            for (const [i, planned] of orders.entries()) {
                if (!active())
                    return
                const order = orderOf(planned)
                let result
                try {
                    result = (await ask("sbp", order, undefined, ours(order))).result
                } catch (error) {
                    result = String(error?.message ?? error)
                }
                if (result === 0) {
                    if (shop.currency && Number.isFinite(resources[shop.currency]))
                        resources[shop.currency] -= planned.cost
                    reportAction(__filename, "bought", { shop: "eventShop", plugin: name, item: null, amount: planned.amount, cost: planned.cost })
                    console.log("eventShopsBought", JSON.stringify(order))
                    done(planned)
                    if (i < orders.length - 1)
                        await pause(1500, 4000)
                    continue
                }
                refuse(order, result)
                if (PACKAGE_CLOSED.includes(err[result])) {
                    soldOut.add(planned.pid)
                    continue
                }
                return
            }
        }))
    }

    function remember(ledger, pass) {
        memory.set("ledger", ledger)
        if (pass)
            memory.set("history", [...(memory.get("history") ?? []), pass].slice(-HISTORY_KEPT))
    }

    async function cycle(active) {
        const wait = () => boxMullerRandom(...LOOK_EVERY)
        const settings = readNow()
        if (settings.list.length == 0) {
            reportStatus("waiting", "statusEventShopsNoList")
            return wait()
        }
        const open = openEvent()
        if (!open) {
            reportStatus("waiting", "statusEventShopsNotOpen")
            return wait()
        }
        const now = Date.now()
        let ledger = plan.ledgerFor(memory.get("ledger"), open.endsAt)
        if (soldOutFor !== ledger.endsAt) {
            soldOut.clear()
            soldOutFor = ledger.endsAt
        }
        remember(ledger)
        const reading = read(open.entry, settings)
        if (!plan.due(settings, ledger, now, { balance: reading.balance, handRan })) {
            reportStatus(...lastPass ?? ["waiting", "statusEventShopsWaiting"])
            return wait()
        }

        const { orders, skipped } = plan.planPass(settings.list, reading, { floor: settings.floor, cap: settings.cap, spent: ledger.spent })
        for (const { pid, reason } of skipped)
            console.log(SKIP_KEY[reason], pid)
        const slot = plan.lastSlot(now, settings.day, settings.hour, settings.utcOffset)
        let bought = 0, spent = 0

        if (settings.logOnly) {
            for (const planned of orders) {
                reportAction(__filename, "bought", { shop: "eventShop", plugin: name, item: null, amount: planned.amount, cost: planned.cost, dryRun: true })
                console.log("eventShopsLogOnly", JSON.stringify(shop.command ? orderOf(planned) : { PID: planned.pid, AMT: planned.amount, cost: planned.cost }))
            }
            lastPass = ["waiting", "statusEventShopsLogOnly", { count: orders.length }]
            reportStatus(...lastPass)
        } else if (!shop.command) {
            once(`unconfirmed:${ledger.endsAt}:${slot}`, "warn", "eventShopsUnconfirmed", shop.label)
            reportStatus("waiting", "statusEventShopsUnconfirmed")
            return wait()
        } else {
            const keepGoing = () => active() && !plan.logOnly(botConfig.plugins[name])
            const done = planned => {
                bought += planned.amount
                spent += planned.cost
                ledger = plan.markPass(ledger, { rule: settings.rule, now, spent: planned.cost, slot })
                remember(ledger)
            }
            await buyAll(orders, keepGoing, done)
            if (!active())
                return
            lastPass = bought > 0 ? ["running", "statusEventShopsBought", { packs: bought, spent }] : ["waiting", "statusEventShopsNothing"]
            reportStatus(...lastPass)
            console.log("eventShopsPassDone", bought, " ", spent)
        }

        if (settings.rule == "byHand")
            handRan = true
        ledger = plan.markPass(ledger, { rule: settings.rule, now, spent: 0, slot })
        remember(ledger, { at: now, rule: settings.rule, logOnly: settings.logOnly, bought, spent, planned: orders.length, skipped: skipped.length })
        return wait()
    }

    events.once("load", () => {
        const wake = chore(name, cycle, boxMullerRandom(2 * MINUTE, 4 * MINUTE))
        events.on("configModified", () => wake(boxMullerRandom(2_000, 6_000)))
        for (const id of shop.events)
            eventGate.onStart(id, () => wake(boxMullerRandom(5_000, 20_000)))
    })
}

module.exports = { start }
