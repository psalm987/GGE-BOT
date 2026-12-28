/**
 * What a `bup` refusal says about an order, by the game's code: 10 coins and 55 resources short, 63 no free slot,
 * 87 a building or unit level the account lacks, 88 and 240 more than the game takes in one order. Any other code,
 * 11 (rubies) among them, is a plain refusal.
 */
const BUP_REFUSALS = { 10: "noResources", 55: "noResources", 63: "queueFull", 87: "levelLocked", 88: "tooMany", 240: "tooMany" }

/** How long an amount the game refused is not tried again: what a castle takes grows with its buildings. */
const TOO_MUCH_KEPT_MS = 24 * 60 * 60_000
/** With no refused amount to aim below, the next one tried is this much more. */
const RAISE = 1.25
/** Taken and refused amounts this close, as a part of the taken one, end the search. */
const CLOSE = 0.2

/**
 * What the game's refusals taught about each order, by a key the caller picks. "levelLocked" stops the key for good,
 * "tooMany" halves its next amount, and any other refusal holds it back for `round`, then 2, 4… rounds, `max` at most.
 * An accepted order ends the backoff and keeps the lowered amount.
 *
 * With `raise` an accepted order that filled its cap raises it, halfway to the smallest amount refused, until the two
 * are close: halving alone settles on 9 where the game takes 15. A refused amount counts for a day, then the cap is
 * tried a little higher again. `limits` starts keys on what was learned before, and `onLimit(key, limit)` hears each
 * change, so a caller can keep them past a restart.
 */
function refusalMemory({ round = 15 * 60_000, max = 60 * 60_000, raise = false, limits = {}, onLimit = () => {} } = {}) {
    const learned = new Map(Object.entries(limits).map(([key, { cap, took, tooMuch, tooMuchAt }]) => [key, { cap, took, tooMuch, tooMuchAt }]))
    const refusedAmount = state => Date.now() - state.tooMuchAt < TOO_MUCH_KEPT_MS ? state.tooMuch : undefined
    function setCap(key, state, cap) {
        state.cap = cap
        onLimit(key, { cap, took: state.took, tooMuch: state.tooMuch, tooMuchAt: state.tooMuchAt })
    }
    /** The next amount to try above the one the game took, or that one again once the refused amount is close. */
    function above(state) {
        const tooMuch = refusedAmount(state)
        if (tooMuch === undefined)
            return Math.ceil(state.took * RAISE)
        return tooMuch - state.took <= Math.max(1, Math.ceil(state.took * CLOSE)) ? state.took : Math.floor((state.took + tooMuch) / 2)
    }
    return {
        /** Whether the game has taken an amount for `key` since it first refused one. */
        hasTaken: key => learned.get(key)?.took !== undefined,
        /** The refusal that holds `key` back now, or undefined when it may be tried. */
        holding(key) {
            const state = learned.get(key)
            return state && (state.locked || state.retryAt > Date.now()) ? state.outcome : undefined
        },
        /** When the first held key that starts with `prefix` may be tried again, or Infinity when none is held. */
        nextRetryAt: prefix => Math.min(Infinity, ...[...learned].flatMap(([key, { retryAt }]) => key.startsWith(prefix) && retryAt > Date.now() ? [retryAt] : [])),
        /** The most `key` may order at once after "too many", Infinity before. */
        cap: key => learned.get(key)?.cap ?? Infinity,
        refused(key, outcome, amount) {
            const state = learned.get(key) ?? {}
            learned.set(key, state)
            state.outcome = outcome
            if (outcome == "levelLocked")
                state.locked = true
            else if (outcome == "tooMany" && amount > 1) {
                state.tooMuch = Math.min(amount, refusedAmount(state) ?? Infinity)
                state.tooMuchAt = Date.now()
                if (!(state.took < amount))
                    state.took = undefined
                setCap(key, state, state.took === undefined ? Math.floor(amount / 2) : above(state))
            }
            else {
                state.refusals = (state.refusals ?? 0) + 1
                state.retryAt = Date.now() + Math.min(max, round * 2 ** (state.refusals - 1))
            }
        },
        accepted(key, amount) {
            const state = learned.get(key)
            if (!state)
                return
            state.refusals = 0
            state.retryAt = 0
            if (!raise || !(amount >= state.cap))
                return
            const settled = state.took === amount
            state.took = amount
            const cap = above(state)
            if (!settled || cap != state.cap)
                setCap(key, state, cap)
        },
    }
}

module.exports = { BUP_REFUSALS, refusalMemory }
