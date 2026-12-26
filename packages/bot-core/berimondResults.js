/**
 * How the attacks on Berimond towers end, for each commander. A long advisor run brings no battle reports, so the
 * result is read from two pushes: the player's event points rise within half a second of a won hit, and right after
 * that the army's march home names its commander (docs/protocol/berimond-kingdom.md). Nothing here talks to the game.
 */

const { ADVISORS } = require("./advisor.js")

/** The `sne` message that says an advisor run stopped early, `advisor+?+reason` (docs/protocol/advisors.md). */
const ADVISOR_STOPPED = 120
/** A message older than this was waiting at login, and was counted when it came. */
const FRESH_SECONDS = 60
/** Points and a march home this close to each other are one hit. So are points and the time a march lands. */
const SAME_HIT_MS = 2000
/** A march is judged this long after it lands, when its points and its march home have long come. */
const JUDGE_AFTER_MS = 10_000

/**
 * @typedef {{ landed: number, won: number, home: number }} Tally `won` hits raised the points, `home` ones had troops left
 * @typedef {{ since: number, total: Tally, commanders: Record<string, Tally>, stops: Record<string, number>, game?: object }} Results
 */

const newTally = () => ({ landed: 0, won: 0, home: 0 })
/** @returns {Results} */
const newResults = now => ({ since: now, total: newTally(), commanders: {}, stops: {} })

/** This many attacks on one tower lost in a row, by any commander, and the tower is too strong for the army. */
const LOSSES_TO_LEAVE = 3
/** A tower that beat the army is left alone this long before one more attack tries it. */
const LEAVE_MS = 15 * 60_000

/**
 * Which towers the player's army keeps losing to. Without this the bot sent a lost army again at once, and in the event
 * of December 2026 one account ended with 2,294 defeats beside 2,131 wins, by the game's own count.
 */
function towerLosses(clock = Date.now) {
    /** Tower -> its losses in a row, until when it is left alone, and whether one attack is out to try it again. */
    const towers = new Map()
    const beaten = tower => towers.get(tower)?.inARow >= LOSSES_TO_LEAVE
    return {
        /** An attack on `tower` ended. Returns true when this loss makes the bot leave it, for the first time or once more. */
        ended(tower, lost) {
            if (!lost)
                return void towers.delete(tower)
            const known = towers.get(tower) ?? { inARow: 0, until: 0, trying: false }
            const { trying } = known
            known.inARow++
            known.trying = false
            towers.set(tower, known)
            if (!beaten(tower))
                return false
            known.until = clock() + LEAVE_MS
            return trying || known.inARow == LOSSES_TO_LEAVE
        },
        /** An attack left for `tower`. One it beat before gets no second attack until this one's end is known, or the wait is over. */
        sent(tower) {
            if (beaten(tower))
                Object.assign(towers.get(tower), { until: clock() + LEAVE_MS, trying: true })
        },
        /** How long `tower` is still left alone, 0 when it may be attacked. */
        leftFor: tower => Math.max(0, (towers.get(tower)?.until ?? 0) - clock()),
    }
}

/**
 * Counts into `results`, the tally of this event so far, which it changes. `onEnd(tower, lost)` hears how each attack
 * ended, in the order they landed. Only one that neither raised the points nor sent troops home is lost: an army that
 * finds its tower fallen comes home without points.
 */
function resultCounter(results, { clock = Date.now, onEnd = () => {} } = {}) {
    /** March id -> the march out, until it is judged. */
    const marches = new Map()
    /** When the points rose, for the rises no hit has claimed. */
    let rises = []
    let points

    /** Takes the rise closest to `at`, if one is close enough. */
    function claimRise(at) {
        const [rise] = rises.filter(time => Math.abs(time - at) <= SAME_HIT_MS).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))
        if (rise === undefined)
            return false
        rises.splice(rises.indexOf(rise), 1)
        return true
    }

    return {
        /** An attack left for a tower. The game can list one march twice. */
        sent({ id, lordID, commander, landsAt, tower }) {
            if (landsAt > clock() && !marches.has(id))
                marches.set(id, { lordID, commander, landsAt, tower, won: false, home: false })
        },
        points(total) {
            if (total > points)
                rises.push(clock())
            points = total
        },
        /** An army started home from a tower. */
        home(lordID) {
            const now = clock()
            const won = claimRise(now)
            const [id, march] = [...marches].find(([, m]) => m.lordID == lordID && !m.home) ?? []
            if (!march)
                return
            // It turned round before it got there: the player cancelled it.
            if (march.landsAt > now + SAME_HIT_MS)
                return void marches.delete(id)
            march.home = true
            march.won = won
        },
        /** Notes from a `sne` message why the game ended a Berimond advisor run early, and returns that failure code. */
        message([, type, header, , , age] = []) {
            const [advisor, , reason] = String(header).split("+").map(Number)
            if (Number(type) == ADVISOR_STOPPED && advisor == ADVISORS.berimond.type && Number(age) <= FRESH_SECONDS && Number.isInteger(reason)) {
                results.stops[reason] = (results.stops[reason] ?? 0) + 1
                return reason
            }
        },
        /** Counts the marches that landed a while ago, and returns how many. */
        judge() {
            const due = [...marches].filter(([, m]) => clock() >= m.landsAt + JUDGE_AFTER_MS)
                .sort(([, a], [, b]) => b.home - a.home || a.landsAt - b.landsAt)
            for (const [id, march] of due) {
                marches.delete(id)
                const won = march.won || claimRise(march.landsAt)
                for (const tally of [results.total, results.commanders[march.commander] ??= newTally()]) {
                    tally.landed++
                    tally.won += Number(won)
                    tally.home += Number(march.home)
                }
                march.lost = !won && !march.home
            }
            for (const [, march] of due.sort(([, a], [, b]) => a.landsAt - b.landsAt))
                onEnd(march.tower, march.lost)
            rises = rises.filter(time => clock() - time < 2 * JUDGE_AFTER_MS)
            return due.length
        },
    }
}

/** The game's own totals of the player's advisor attacks in this event, from an `aao` reply. */
const advisorTotals = (reply, now) => ({ at: now, wins: Number(reply.W) || 0, defeats: Number(reply.D) || 0, unsent: Number(reply.P) || 0, unitsLost: Number(reply.LU) || 0, toolsLost: Number(reply.LT) || 0 })

module.exports = { LOSSES_TO_LEAVE, LEAVE_MS, newResults, towerLosses, resultCounter, advisorTotals }
