/**
 * The Khan plugin's settings, parsed: which waves carry rage tools or tablet chests, the taunt rules and the defence
 * tools it keeps in stock. Nothing here talks to the game.
 */
const { choice } = require("./army.js")
const { battleReportHeader } = require("./battleReports.js")
const { stockOptions, spendOptions } = require("./stockOptions.js")

/** A wave count of the `rageWaves` and `boosterWaves` Selects, by choice. The last choice is every wave that is left. */
const WAVE_COUNTS = [0, 1, 2, 3, 4, 5, Infinity]
const WAVE_COUNT_CHOICES = ["None", "1 wave", "2 waves", "3 waves", "4 waves", "5 waves", "Every later wave"]
const EVERY = WAVE_COUNTS.length - 1

/**
 * The wave options of the Khan plugin. `rageWaves` replaced the text option `wavesTillChests`, which counted the first
 * wave too: a stored "4" meant three rage waves. Anything it couldn't read as a number sent rage tools in every wave.
 */
const khanWaveOptions = () => [
    {
        type: "Select", key: "rageWaves", selection: WAVE_COUNT_CHOICES, default: 3, army: "autofill",
        legacy: { from: { wavesTillChests: "4" }, cases: [["", 0], ["0", 0], ["1", 0], ["2", 1], ["3", 2], ["4", 3], ["5", 4], ["6", 5]].map(([text, waves]) => [{ wavesTillChests: text }, waves]), otherwise: EVERY },
    },
    {
        type: "Select", key: "boosterWaves", selection: WAVE_COUNT_CHOICES, default: EVERY, army: "autofill",
        // Rage waves come first, so "Every later wave" of them leaves no wave for the chests picked here.
        warnWhen: [{ key: "rageWaves", in: [EVERY] }, { key: "boosterWaves", in: [1, 2, 3, 4, 5, EVERY] }, { key: "tabletsOnly", in: [0] }],
    },
    { type: "OrderedList", key: "rageTools", catalog: "tools", default: [], army: "autofill" },
    { type: "OrderedList", key: "tabletChests", catalog: "tools", default: [], army: "autofill" },
]

/** The defence tools the plugin can keep in stock, as [option key, wodID]: flaming arrows, hurling rocks, gate reinforcement and sharpened stakes. */
const DEFENCE_TOOLS = [["stockFlamingArrows", 629], ["stockHurlingRocks", 637], ["stockGateReinforcement", 626], ["stockSharpenedStakes", 634]]
/** The taunt and stock options. Every stock starts at 0, which buys nothing. */
const khanChainOptions = () => [
    { type: "Checkbox", key: "tabletsOnly", default: false },
    { type: "Number", key: "pauseAtTaunts", min: 0, max: 500, unit: "attacks", default: 0 },
    { type: "Number", key: "tauntMinDefenders", min: 0, max: 2_147_483_647, step: 1000, unit: "troops", default: 0 },
    { type: "Label", key: "defenceStock" },
    { type: "Checkbox", key: "keepDefence", default: false },
    ...stockOptions(DEFENCE_TOOLS),
    ...spendOptions(),
]

const idList = value => Array.isArray(value) ? value.filter(Number.isInteger) : []

/** The plugin's wave and taunt settings, from options already read through `readLegacy`. */
const parseKhan = options => ({
    rageWaves: choice(WAVE_COUNTS, options.rageWaves, 3),
    boosterWaves: choice(WAVE_COUNTS, options.boosterWaves, Infinity),
    rageTools: idList(options.rageTools),
    tabletChests: idList(options.tabletChests),
    tabletsOnly: Boolean(options.tabletsOnly),
    pauseAtTaunts: Math.max(0, Number(options.pauseAtTaunts) || 0),
    tauntMinDefenders: Math.max(0, Number(options.tauntMinDefenders) || 0),
    keepDefence: Boolean(options.keepDefence),
})

/**
 * What wave `index` carries besides troops, for a wave after the first: rage waves come first, then booster waves.
 * With `tabletsOnly` the bot never taunts, so the rage waves carry tablet chests too.
 */
const waveKind = ({ rageWaves, boosterWaves, tabletsOnly }, index) =>
    index <= rageWaves ? tabletsOnly ? "booster" : "rage" : index <= rageWaves + boosterWaves ? "booster" : "troops"

/**
 * The order a spy-filled wave 1 takes its tools in, for planSpyWave, as autofill orders them: the event's own tools, most
 * tablets first, then ordinary ones, weakest first. Workshop tools with a limit per wave (`amountPerWave`), which
 * autofill never spends, come last.
 */
const spyToolOrder = ({ lowValueChests, eventWallToolsFirst }) => {
    const isEvent = info => info.khanTabletBooster != undefined
    const tier = info => info.amountPerWave != undefined ? 2 : isEvent(info) == !eventWallToolsFirst ? 0 : 1
    const tablets = info => Number(info.khanTabletBooster ?? 0) * (lowValueChests ? 1 : -1)
    return (a, b, bonus) => tier(a) - tier(b) || tablets(a) - tablets(b) || (tier(a) == 2 ? 0 : Number(a[bonus]) - Number(b[bonus]))
}

/** The alliance Khan camp's owner, `BASIC_ALLIANCE_NOMAD_CAMP_PLAYER_ID` in the client. */
const KHAN_OWNER = -801

/** Whether a march is a Khan attack on the player: it isn't the player's own and comes from a Khan camp. */
const isTaunt = (march, playerID, campType) =>
    march.targetOwner?.ownerID == playerID && march.owner?.ownerID != playerID &&
    (march.sourceAttack?.type == campType || march.owner?.ownerID == KHAN_OWNER)

/** How many Khan attacks are on their way to the player. */
const incomingTaunts = (movements, playerID, campType) => movements.filter(march => isTaunt(march, playerID, campType)).length

/** `SUBTYPE_ATTACK_NPC` in the client, the attack subtype of an NPC's battle report. */
const ATTACK_NPC = 2
/** The result of a battle report as the client numbers it for the defender: 1 is `DEFENDER_SUCCESS`, 3 is `DEFENDER_FAILED`. */
const DEFENCE_RESULTS = { 1: "held", 3: "lost" }

/**
 * Whether a `sne` message `[id, type, header, ...]` reports a defence of the player against an NPC, and how it went:
 * "held", "lost", or undefined for anything else.
 */
function defenceResult(message, playerID) {
    const report = battleReportHeader(message)
    if (!report || report.subtypeAttack != ATTACK_NPC || report.ownerID != playerID)
        return undefined
    return DEFENCE_RESULTS[report.subtypeResult]
}

/** How long before a report an expected landing still matches it, and how long after, in milliseconds. */
const LANDING_BEFORE_MS = 60_000
const LANDING_AFTER_MS = 15_000
/** An expected landing is forgotten this long after its time, in milliseconds. */
const LANDING_STALE_MS = 5 * 60_000

/**
 * The arrival times of the Khan attacks on their way, to tell a Khan's battle report from another NPC's. A report
 * comes a little before or after the arrival the movement gave, so `claim` takes the earliest arrival near `nowMs`.
 */
function tauntLandings(clock = Date.now) {
    let arrivals = []
    const forget = nowMs => { arrivals = arrivals.filter(at => at >= nowMs - LANDING_STALE_MS) }
    return {
        expect(arrivalMs) {
            forget(clock())
            arrivals.push(arrivalMs)
        },
        claim(nowMs) {
            forget(nowMs)
            const near = arrivals.filter(at => at >= nowMs - LANDING_BEFORE_MS && at <= nowMs + LANDING_AFTER_MS)
            if (near.length == 0)
                return false
            arrivals.splice(arrivals.indexOf(Math.min(...near)), 1)
            return true
        },
    }
}

/** Why a full rage bar is not spent on a taunt, in the order the reasons are checked, each with the state that sets it. */
const TAUNT_HOLDS = [
    ["off", state => state.tabletsOnly || state.dryRun],
    ["stopped", state => state.quit],
    ["defenceLost", state => state.defenceLost],
    ["defenceShort", state => state.defenceShort],
    ["defendersShort", state => state.gate == "defendersShort"],
    ["toolsShort", state => state.gate == "toolsShort"],
    ["defenceUnread", state => state.gate == "defenceUnread"],
]

/** The tools every slot of a defended wall side needs before the Khan is taunted. */
const WALL_SLOT_TOOLS = 10

/**
 * The defensive troops in a castle's unit inventory: soldiers (they have a `role`) whose `fightType` is 1, the game's
 * flag for a defender. Attack troops are 0 and defence tools have no `role`. This is the "defenders" count of a
 * castle's defence screen, wherever they stand (wall, courtyard or storage).
 */
const defendersIn = inventory =>
    (inventory ?? []).reduce((sum, { amount, unitInfo }) => sum + (unitInfo?.role && unitInfo.fightType == 1 ? Number(amount) || 0 : 0), 0)

/**
 * Whether the main castle may be taunted into a Khan attack. `layout` is a `dfc` reply, `defenders` the troops from
 * `defendersIn`, `minDefenders` the troops it needs (0 turns the gate off), and `armies` the Khan attacks already on
 * their way. A wall side is defended when it has a troop share (`UP` above 0), and every slot of a defended side needs
 * `WALL_SLOT_TOOLS` tools for each of those armies and the new one, since each landing uses about that many (Lazy
 * Lord's attackKhan.js weakSlots; medium confidence). Returns undefined when the castle passes, else the hold with the
 * counts that explain it.
 */
function defenceGate(layout, defenders, minDefenders, armies = 0) {
    if (!(minDefenders > 0))
        return undefined
    if (defenders < minDefenders)
        return { hold: "defendersShort", have: defenders, need: minDefenders }
    const need = WALL_SLOT_TOOLS * (armies + 1)
    let short = 0
    for (const side of ["L", "M", "R"]) {
        const wall = layout?.dfw?.[side]
        if (!(Number(wall?.UP) > 0))
            continue
        short += (wall.S ?? []).filter(([tool, amount]) => tool == -1 || amount < need).length
    }
    return short > 0 ? { hold: "toolsShort", short, need } : undefined
}

/** The first reason taunts are held, or undefined when the bar may be spent. */
const tauntHold = state => TAUNT_HOLDS.find(([, held]) => held(state))?.[0]

module.exports = { defenceGate, defendersIn, tauntHold, TAUNT_HOLDS, defenceResult, tauntLandings, khanWaveOptions, khanChainOptions, parseKhan, waveKind, spyToolOrder, isTaunt, incomingTaunts, DEFENCE_TOOLS }
