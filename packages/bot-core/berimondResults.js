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

/** Counts into `results`, the tally of this event so far, which it changes. */
function resultCounter(results, clock = Date.now) {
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
        sent({ id, lordID, commander, landsAt }) {
            if (landsAt > clock() && !marches.has(id))
                marches.set(id, { lordID, commander, landsAt, won: false, home: false })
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
        /** Notes from a `sne` message why the game ended a Berimond advisor run early. */
        message([, type, header, , , age] = []) {
            const [advisor, , reason] = String(header).split("+").map(Number)
            if (Number(type) == ADVISOR_STOPPED && advisor == ADVISORS.berimond.type && Number(age) <= FRESH_SECONDS && Number.isInteger(reason))
                results.stops[reason] = (results.stops[reason] ?? 0) + 1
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
            }
            rises = rises.filter(time => clock() - time < 2 * JUDGE_AFTER_MS)
            return due.length
        },
    }
}

/** The game's own totals of the player's advisor attacks in this event, from an `aao` reply. */
const advisorTotals = (reply, now) => ({ at: now, wins: Number(reply.W) || 0, defeats: Number(reply.D) || 0, unsent: Number(reply.P) || 0, unitsLost: Number(reply.LU) || 0, toolsLost: Number(reply.LT) || 0 })

module.exports = { newResults, resultCounter, advisorTotals }
