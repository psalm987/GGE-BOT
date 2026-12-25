/**
 * The game's attack advisors (docs/protocol/advisors.md): the player activates one for an event, and one `cra` then
 * starts a run of attacks that the game repeats by itself. Seen live for Berimond. The client's code uses the same
 * messages for the Nomad and Samurai advisors, which have not been seen live.
 */
const { ask } = require("./chores.js")
const err = require("./err.json")
const { xtHandler, playerInfo } = require("./ggeBot.js")
const { activeEvent, movementEvents, resources } = require("./protocols.js")

const MINUTE = 60_000

/** The advisor type in `aa`, `aao` and `cra`, and the resource that counts its own tokens. */
const ADVISORS = Object.freeze({
    nomad: { type: 1, token: "nomadAdvisorToken" },
    samurai: { type: 2, token: "samuraiAdvisorToken" },
    berimond: { type: 3, token: "berimondAdvisorToken" },
})

/** What makes a `cra` an advisor run of `count` attacks. As the client, it asks for every report of a run of up to 25. */
function advisorFields(type, count) {
    const AAC = Math.min(9999, Math.max(2, Math.floor(count)))
    return { AAC, AASM: AAC <= 25 ? 1 : 0, AAT: type }
}

/** A token is good for one event, so none goes with less of it left than this. */
const ADVISOR_MIN_LEFT_MS = 60 * MINUTE
/** Whether the advisor is "active" for the event in `info` (its `sei` entry), should be "activate"d, or is "off". */
function advisorStep({ info, tokens, mayActivate, leftMs }) {
    if (!(info?.ACI > 0))
        return "off"
    if (info.AAA == 1)
        return "active"
    return mayActivate && leftMs >= ADVISOR_MIN_LEFT_MS && (info.AAF == 1 || tokens > 0) ? "activate" : "off"
}

/**
 * The state of one event's advisor. `lines` names the log lines `{ activated, refused, inactive }`. `ready` says whether
 * the next attack starts a run, and activates the advisor first when `mayActivate` says so. `reset` is for a new event.
 */
function eventAdvisor({ type, token }, eventID, lines) {
    let activated, asked, saidOff
    const reset = () => { activated = asked = saidOff = false }
    reset()
    xtHandler.on("aa", (obj, result) => {
        if (Number(result) == 0 && Number(obj?.AAT) == type)
            activated = true
    })
    async function ready({ mayActivate, leftMs, dryRun }) {
        const tokens = (Number(resources[token]) || 0) + (Number(resources.advisorFreeToken) || 0)
        const step = activated ? "active" : advisorStep({ info: activeEvent(eventID), tokens, mayActivate, leftMs })
        if (step == "active")
            return true
        // A token costs real money, so activation is asked for once.
        if (step == "activate" && !dryRun && !asked) {
            asked = true
            const { result } = await ask("aa", { AAT: type })
            if (result === 0) {
                activated = true
                console.log(lines.activated)
                return true
            }
            console.warn(lines.refused, err[result] ?? result ?? "TIMED_OUT")
        }
        if (!saidOff)
            console.warn(lines.inactive)
        saidOff = true
        return false
    }
    return { ready, reset }
}

/** A run whose next attack is this late may be over, so the game is asked. */
const LATE_MS = MINUTE
/** While the game says the run goes on, or doesn't answer, it is asked again this much later. */
const ASK_AGAIN_MS = 3 * MINUTE
/** A run with no march for this long is given up, whatever the game's count says: the player may have runs of their own. */
const GIVE_UP_MS = 2 * 60 * MINUTE
const CHECK_EVERY_MS = 15_000

/**
 * The advisor runs under way on areas of `areaType`, started by the bot or the player. A run ends with the march home of
 * its last attack. The game can also end it early, or let time pass between two attacks, and only `aao.C`, how many
 * commanders are in a run, tells these apart. `keepBusy(lordID, until)` keeps the commander out of other hands meanwhile.
 * `onRepeat(area, advisor)` is called for each attack the game sends by itself.
 */
function advisorRuns({ type }, areaType, { keepBusy, onRepeat }) {
    /** Commander -> its run on the camp `key`: `count` attacks, `number` the latest, `dueAt` when its army is home. */
    const runs = new Map()
    const keyOf = area => `${area.x}:${area.y}`
    const mine = owner => owner?.ownerID == playerInfo.playerID

    function see(area, lordID, { number, count }, dueAt) {
        const key = keyOf(area)
        const known = runs.get(lordID)?.key == key ? runs.get(lordID) : undefined
        const run = { key, count, number: Math.max(number, known?.number ?? 0), dueAt, askAt: dueAt + LATE_MS }
        runs.set(lordID, run)
        keepBusy(lordID, run.askAt + LATE_MS)
        if (number > 1 && number > (known?.number ?? 0))
            onRepeat(area, { number, count })
    }

    movementEvents.on("outgoing", movement => {
        const { advisor } = movement
        if (advisor?.type != type)
            return
        if (mine(movement.targetOwner)) {
            if (movement.sourceAttack?.type == areaType)
                see(movement.sourceAttack, movement.lord.lordID, advisor, movement.endsAt)
        }
        else if (mine(movement.owner) && movement.targetAttack?.type == areaType)
            see(movement.targetAttack, movement.lord.lordID, advisor, movement.endsAt + (Number(movement.totalTime) || 0))
    })
    movementEvents.on("return", movement => {
        if (movement.advisor?.type != type || !movement.advisor.last || !mine(movement.targetOwner))
            return
        runs.delete(movement.lord.lordID)
    })

    let asking = false
    setInterval(async () => {
        const now = Date.now()
        if (asking || ![...runs.values()].some(run => now >= run.askAt))
            return
        asking = true
        const { reply, result } = await ask("aao", { AAT: type }).catch(() => ({}))
        asking = false
        const alive = result === 0 ? Number(reply.C) || 0 : Infinity
        // The game says how many runs are over, not which: the most overdue ones.
        for (const [lordID, run] of [...runs].sort(([, a], [, b]) => a.dueAt - b.dueAt))
            if (Date.now() >= run.askAt) {
                if (alive < runs.size || Date.now() >= run.dueAt + GIVE_UP_MS)
                    runs.delete(lordID)
                else {
                    run.askAt = Date.now() + ASK_AGAIN_MS
                    keepBusy(lordID, run.askAt + LATE_MS)
                }
            }
    }, CHECK_EVERY_MS).unref?.()

    return {
        /** How many commanders are in a run on `area`. */
        on: area => [...runs.values()].filter(run => run.key == keyOf(area)).length,
        /** The attacks the game still sends for the runs under way. */
        left: () => [...runs.values()].reduce((sum, run) => sum + run.count - run.number, 0),
        size: () => runs.size,
        /** A run of `count` the bot just started, whose army is home at `dueAt`. */
        started(area, lordID, count, dueAt) {
            runs.delete(lordID)
            see(area, lordID, { number: 1, count }, dueAt)
        },
        clear: () => runs.clear(),
    }
}

module.exports = { ADVISORS, advisorFields, advisorStep, eventAdvisor, advisorRuns }
