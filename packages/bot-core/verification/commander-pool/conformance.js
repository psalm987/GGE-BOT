// Runs the real plugins/commander.js with the game connection stubbed out and
// checks the behaviours CommanderPool.tla assumes about it. Each check prints
// what it observed; check.sh compares that with what the model expects.
//
// Usage: node verification/commander-pool/conformance.js   (prints JSON)

const path = require("node:path")
const Module = require("node:module")
const { EventEmitter } = require("node:events")
const { mock } = require("node:test")

// The safety net logs each reclaim, and check.sh reads this script's output as JSON.
console.debug = () => {}

const commanderPath = path.join(__dirname, "..", "..", "plugins", "commander.js")
// commander.js keeps part of its state here, so a fresh pool needs a fresh copy of it too.
const sendsPath = path.join(__dirname, "..", "..", "commanderSends.js")
const AUTO_STATION = "/plugins/autoStation.js"

// Fresh copy of commander.js with two commanders loaded and nothing in use.
function loadPool(lordIDs = [1, 2]) {
    const xtHandler = new EventEmitter()
    const stubBot = {
        xtHandler,
        playerInfo: { playerID: 7 },
        waitForResult: () => new Promise(() => {}),
        botConfig: { plugins: {} },
        events: new EventEmitter(),
    }
    class Lord {
        constructor(e) {
            this.lordID = e.ID
            this.lordPosition = e.VIS
        }
    }
    const stubProtocols = { ClassTypes: { Lord }, movementEvents: new EventEmitter() }

    const originalLoad = Module._load
    Module._load = function (request, parent, isMain) {
        if (request === "node:worker_threads") return { isMainThread: false, parentPort: { postMessage() {} } }
        if (/ggeBot(\.js)?$/.test(request)) return stubBot
        if (/protocols(\.js)?$/.test(request)) return stubProtocols
        return originalLoad.call(this, request, parent, isMain)
    }
    try {
        delete require.cache[require.resolve(commanderPath)]
        delete require.cache[require.resolve(sendsPath)]
        const pool = require(commanderPath)
        xtHandler.emit("gli", { C: lordIDs.map((ID, i) => ({ ID, VIS: i })) }, 0)
        const { movementEvents } = stubProtocols
        const march = lordID => ({ owner: { ownerID: 7 }, targetOwner: { ownerID: 7 }, lord: { lordID } })
        return {
            pool, movementEvents,
            // Auto Station's claim for one castle; the result holds the commander it got, if any.
            claim(options) {
                const got = {}
                got.cancel = pool.claimFirst(undefined, AUTO_STATION, lord => (got.lordID = lord.lordID), options)
                return got
            },
            leaves: lordID => movementEvents.emit("outgoing", march(lordID)),
            returns: lordID => movementEvents.emit("return", march(lordID)),
        }
    } finally {
        Module._load = originalLoad
    }
}

const settled = async (promise, ticks = 20) => {
    let done = false
    promise.then(() => (done = true))
    for (let i = 0; i < ticks; i++) await Promise.resolve()
    return done
}

// The promise's value, or undefined if it has not settled after `ticks`
// microtasks. No check may wait on a promise that never settles: Node would
// exit without printing anything.
const valueOf = async (promise, ticks = 20) => {
    let value
    promise.then(v => (value = v))
    for (let i = 0; i < ticks; i++) await Promise.resolve()
    return value
}

async function main() {
    const results = {}

    // A1: the fast path marks the commander used before it returns, so a
    // second caller never gets the same one (model: Start/Acquire is atomic).
    {
        const { pool } = loadPool()
        const a = pool.waitForCommanderAvailable()
        const b = pool.waitForCommanderAvailable()
        const [la, lb] = await Promise.all([valueOf(a), valueOf(b)])
        results.fastPathMarksUsed = !!la && !!lb && la.lordID !== lb.lordID
    }

    // A2: with every commander in use, the caller waits (model: "waiting").
    {
        const { pool } = loadPool()
        await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        results.waitsWhenAllUsed = !(await settled(pool.waitForCommanderAvailable()))
    }

    // A3: freeCommander wakes only the first waiter that registered (model:
    // FreeState wakes Head(waiters)).
    {
        const { pool } = loadPool()
        const a = await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const first = pool.waitForCommanderAvailable()
        const second = pool.waitForCommanderAvailable()
        pool.freeCommander(a.lordID)
        const firstWoke = await settled(first)
        const secondWoke = await settled(second)
        results.freeWakesFirstWaiterOnly = firstWoke && !secondWoke
    }

    // A4: freeing a commander that is not in use wakes nobody (model:
    // FreeState returns the pool unchanged when l \notin used).
    {
        const { pool } = loadPool()
        await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        pool.freeCommander(99)
        results.freeUnusedIsNoop = !(await settled(waiter))
    }

    // A5: a commander's return movement frees it (the "return" handler in
    // commander.js, model: MarchReturns).
    {
        const { pool, movementEvents } = loadPool()
        const a = await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        movementEvents.emit("return", { targetOwner: { ownerID: 7 }, lord: { lordID: a.lordID } })
        results.returnFrees = await settled(waiter)
    }

    // A5b: an advisor run's march home frees nobody unless it is the last
    // one, as the game sends the next attack by itself (model: the whole run
    // is one march, and MarchReturns is the end of its last trip home).
    {
        const { pool, movementEvents } = loadPool()
        const a = await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        movementEvents.emit("return", { targetOwner: { ownerID: 7 }, lord: { lordID: a.lordID }, advisor: { last: false } })
        results.advisorRunReturnFreesNobody = !(await settled(waiter))
    }

    // A6: the woken waiter marks the commander used one microtask after the
    // free, not during it. Code that calls waitForCommanderAvailable in the
    // same synchronous run as freeCommander gets the same commander. This is
    // what attackKhan/Nomads/Samurai/BerimondInvasion do: freeCommander(...)
    // then `continue`/`break` back to the top of `while (!quit)`.
    // (model: Resume is a separate step; LoopPlugins re-acquire inside React)
    {
        const { pool } = loadPool()
        const khanLord = await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        await Promise.resolve()
        pool.freeCommander(khanLord.lordID)
        const khanAgain = pool.waitForCommanderAvailable() // `continue`
        const [w, k] = await Promise.all([valueOf(waiter), valueOf(khanAgain)])
        results.sameRunReacquireGetsWokenCommander = !!w && !!k && w.lordID === k.lordID
    }

    // A7: code that re-enters one microtask or more after the free (the
    // sendHit loops in sharedBarron/sharedFortress/attackStormForts:
    // `return true` then `while (await sendHit())`) waits instead.
    {
        const { pool } = loadPool()
        const lord = await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        await Promise.resolve()
        pool.freeCommander(lord.lordID)
        await Promise.resolve()
        const again = pool.waitForCommanderAvailable()
        await settled(waiter)
        results.laterReacquireWaits = !(await settled(again))
    }

    // B1: a claim takes a free commander before one a loop holds, and the
    // loop keeps its own (model: ClaimLeaving takes from `free` first).
    {
        const { pool, claim } = loadPool()
        const loopLord = await pool.waitForCommanderAvailable()
        const got = claim({ held: true })
        results.claimTakesFreeFirst = got.lordID !== undefined && got.lordID !== loopLord.lordID && pool.commitSend(loopLord.lordID)
    }

    // B2: ahead of the troops leaving, a claim takes no commander a loop
    // holds (model: ClaimAhead only takes from `free`, else "reserved").
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        results.claimAheadLeavesHeld = claim().lordID === undefined && !pool.isClaimed(1)
    }

    // B3: with `held`, a claim takes a commander a loop holds and has not
    // sent (model: ClaimLeaving takes from `held`).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        results.claimLeavingTakesHeld = claim({ held: true }).lordID === 1 && pool.isClaimed(1)
    }

    // B4: a commander whose "cra" is on its way is not taken (model: Run adds
    // it to `sending`, which ClaimLeaving leaves out).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const sends = pool.commitSend(1)
        results.claimLeavesSending = sends && claim({ held: true }).lordID === undefined
    }

    // B5: the loop a commander was taken from cannot send with it (model:
    // Run gives "lordTaken" for a suspended commander).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        claim({ held: true })
        results.takenHandleCannotSend = pool.commitSend(1) === false
    }

    // B6: its free wakes no waiter and leaves the claim alone (model:
    // PluginFree only ends the suspension).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        claim({ held: true })
        pool.freeCommander(1)
        results.takenHandleCannotFree = !(await settled(waiter)) && pool.isClaimed(1)
    }

    // B7: once the station's army left with it, the loop still can neither
    // send nor free it (model: Outgoing keeps `suspended`).
    {
        const { pool, claim, leaves } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        claim({ held: true })
        leaves(1)
        const sends = pool.commitSend(1)
        pool.freeCommander(1)
        results.takenHandleStaysOutWhileMarching = sends === false && !(await settled(waiter))
    }

    // B8: Auto Station lets go before the loop found out, and the loop holds
    // its commander again (model: ReleaseClaim on a suspended commander).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        claim({ held: true })
        pool.releaseClaim(1)
        results.releaseRestoresHolder = !(await settled(waiter)) && pool.commitSend(1)
    }

    // B9: the station's army comes home before the loop found out, and the
    // loop holds its commander again (model: Home on a suspended commander).
    {
        const { pool, claim, leaves, returns } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        claim({ held: true })
        leaves(1)
        returns(1)
        results.homeRestoresHolder = !(await settled(waiter)) && pool.commitSend(1)
    }

    // B10: after the loop let go, Auto Station letting go frees the commander
    // for the first waiter (model: ReleaseClaim calls Release).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const waiter = pool.waitForCommanderAvailable()
        claim({ held: true })
        pool.freeCommander(1)
        pool.releaseClaim(1)
        results.releaseFreesWhenHolderLetGo = await settled(waiter)
    }

    // B11: a commander that comes home goes to a castle's claim before any
    // waiting loop, however long the loop has waited (model: Release serves
    // `reserved` before `waiters`).
    {
        const { pool, claim, leaves, returns } = loadPool([1])
        await pool.waitForCommanderAvailable()
        pool.commitSend(1)
        leaves(1)
        const waiter = pool.waitForCommanderAvailable()
        await Promise.resolve()
        const got = claim()
        returns(1)
        results.reservedServedBeforeWaiters = got.lordID === 1 && pool.isClaimed(1) && !(await settled(waiter))
    }

    // B12: a second castle never takes a commander the first one claimed,
    // also not when the loop it came from frees it (model: ClaimLeaving
    // leaves out `claimed`, and PluginFree wakes no "reserved" listener).
    {
        const { pool, claim } = loadPool([1])
        await pool.waitForCommanderAvailable()
        const first = claim({ held: true })
        const second = claim({ held: true })
        pool.freeCommander(1)
        results.castlesNeverShare = first.lordID === 1 && second.lordID === undefined
    }

    // B13: a reservation that was called off takes no commander, and the one
    // that comes home goes to the waiting loop (model: GiveUp and
    // ClaimLeaving take the castle out of `reserved`).
    {
        const { pool, claim, leaves, returns } = loadPool([1])
        await pool.waitForCommanderAvailable()
        pool.commitSend(1)
        leaves(1)
        const got = claim()
        got.cancel()
        const waiter = pool.waitForCommanderAvailable()
        await Promise.resolve()
        returns(1)
        results.calledOffReservationTakesNothing = got.lordID === undefined && !pool.isClaimed(1) && (await settled(waiter))
    }

    // B14: Auto Station can tell a commander it took from a loop that has
    // not found out, and how many more a leaving army could take (model:
    // StationHandsOver reads `suspended`; `mayTakeHeld` in autoStation.js
    // counts what ClaimLeaving's `held` holds).
    {
        const { pool, claim } = loadPool()
        await pool.waitForCommanderAvailable()
        await pool.waitForCommanderAvailable()
        const heldBefore = pool.heldCommanderCount(undefined, AUTO_STATION)
        const got = claim({ held: true })
        const known = pool.isSuspended(got.lordID) && pool.heldCommanderCount(undefined, AUTO_STATION) === 1
        pool.freeCommander(got.lordID)
        results.takenFromLoopIsKnown = heldBefore === 2 && known && !pool.isSuspended(got.lordID)
    }

    // C1-C4 run the safety net on a mocked clock. The pool has one commander
    // and no movement list, as when the list has dropped a station whose
    // "cds" reply named no stay. `stations` is the station's march as the
    // "outgoing" event carries it: 2 minutes there, to another player's castle.
    const MINUTE = 60_000, HOUR = 60 * MINUTE
    const stationedPool = hold => {
        mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 })
        const { pool, claim, movementEvents, returns } = loadPool([1])
        const { lordID } = claim()
        movementEvents.emit("outgoing", { owner: { ownerID: 7 }, targetOwner: { ownerID: 3 }, lord: { lordID }, endsAt: 2 * MINUTE, totalTime: 2 * MINUTE })
        if (hold !== undefined)
            pool.commanderStationed(lordID, hold)
        const busy = () => pool.freeCommanderCount(undefined, AUTO_STATION) === 0
        return { pool, returns, busy }
    }

    // C1: with no hold the safety net frees a stationed commander 60 s after
    // one more trip (model: Reclaim is enabled under "stationSkipsHold").
    {
        const { busy } = stationedPool()
        mock.timers.tick(6 * MINUTE)
        results.netFreesAStationWithNoHold = !busy()
        mock.timers.reset()
    }

    // C2: the safety net leaves a commander held as stationed alone (model:
    // Reclaim needs l \notin pool.stationed).
    {
        const { busy } = stationedPool(12 * HOUR)
        mock.timers.tick(6 * HOUR)
        results.stationedOutlivesTheNet = busy()
        mock.timers.reset()
    }

    // C3: the march home ends the hold (model: Home clears pool.stationed).
    {
        const { busy, returns } = stationedPool(12 * HOUR)
        mock.timers.tick(HOUR)
        const before = busy()
        returns(1)
        results.returnEndsStationHold = before && !busy()
        mock.timers.reset()
    }

    // C4: a refusal by the game does not end the hold (model: Refused keeps
    // pool.stationed), and the hold ends 60 s after the army is home at the
    // latest, which the model leaves out as it has no clock.
    {
        const { pool, busy } = stationedPool(HOUR)
        pool.commanderRefused(1)
        mock.timers.tick(HOUR + MINUTE / 2)
        const before = busy()
        mock.timers.tick(MINUTE)
        results.stationHoldOutlivesRefusalAndExpires = before && !busy()
        mock.timers.reset()
    }

    console.log(JSON.stringify(results))
}

main().catch(e => {
    console.error(e)
    process.exit(2)
})
