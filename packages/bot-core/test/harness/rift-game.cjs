/**
 * A stand-in for the game around the Rift Raid plugin, for plugin tests. The real attack engine builds each frame and the
 * real army, towers and status modules run; the portal lookup, the attack queue, the attack screen, the commander pool and
 * the send are stood in. The plugin starts when a test emits `eventStart` through `start`.
 *
 * `lookups` is what each `fnm` asked for. A send is recorded in `sent` with the time it left (`at`), takes one commander
 * of the stand-in pool and puts the march on `movements` the way protocols.js does. `held` is how many commanders the
 * plugin holds without having sent or freed them, and `mostHeld` the most it held at once.
 */
const { EventEmitter } = require("node:events")
const { loadModule, fakeBot } = require("./load.cjs")
const { melee, ranged, tool } = require("./army-bots.cjs")
const items = require("../fixtures/rift-items.json")
const { AreaType } = require("../../areaTypes.js")
const ActionType = require("../../actions.json")

const OWN = 7
const PORTAL = { type: AreaType.riftPortal, x: 640, y: 650, extraData: [] }
const horses = [
    { wodID: 1, costFactorC1: "1", costFactorC2: "0", unitBoost: "10" },
    { wodID: 2, costFactorC1: "1", costFactorC2: "0", unitBoost: "5" },
]
const BOSS = { BID: 1, BLID: 1, BS: 0, HP: 100 }
const inventory = () => [melee(601, 500_000, { meleeAttack: "90" }), ranged(603, 500_000, { rangeAttack: "80" })]

/** A march at the portal as protocols.js lists it. `ownerID` 7 is the player. */
const march = ({ id, ownerID = 99, lordID = 50, arrivesAt, totalTime = 50_000 }) => ({
    id, totalTime, arrivesAt, lord: { lordID }, owner: { ownerID }, targetOwner: { ownerID: -1202 }, targetAttack: { type: AreaType.riftPortal, x: 640, y: 650 },
})

function riftGame({
    options = {}, units = inventory(), movements = [], commanders = 1, portal = PORTAL, effects = {}, refuse = () => undefined, screen = async () => {},
} = {}) {
    const bot = fakeBot()
    bot.playerInfo.level = 70
    bot.playerInfo.playerID = OWN
    bot.botConfig.plugins.attackRift = { commanderWhiteList: "1-99", ...options }
    const messages = []
    const movementEvents = new EventEmitter()
    const castle = Object.assign(new EventEmitter(), {
        id: 1, kingdomID: 0, areaInfo: { type: AreaType.mainCastle, x: 100, y: 100 }, unlockedHorses: [1, 2], unitInventory: units,
    })
    const game = { portal, lookups: [], sent: [], screens: [], refused: [], held: 0, mostHeld: 0, taken: [], troopsWaits: 0, nextMarch: 1000 }
    const protocols = {
        castles: [castle], movements, movementEvents, ClassTypes: {}, AreaType, KingdomID: { greatEmpire: 0 },
        resources: { pegasusTicket: 5, coins: 0 }, lookTurn: task => task(),
        ClientCommands: {
            getNextMapObject: async (...asked) => {
                game.lookups.push(asked)
                return game.portal ? { areaInfo: game.portal, result: 0 } : { result: 275 }
            },
        },
    }
    const engine = loadModule("plugins/attack/attack.js", { bot, items: { horses }, extra: { protocols } }).mod
    const attack = {
        ...engine,
        waitToAttack: async job => job(),
        waitForTroops: async () => {
            game.troopsWaits++
            await new Promise(resolve => setTimeout(resolve, 5 * 60_000))
        },
        openAttackScreen: async (_castle, areaInfo, kid, commander, context) => {
            game.screens.push([areaInfo.x, areaInfo.y, context])
            await screen(areaInfo)
            return commander
        },
        sendAttack: async (attackInfo, kid, x, y, context = {}) => {
            if (context.dryRun)
                return { dryRun: true }
            const refusal = refuse(attackInfo, game.sent.length)
            if (refusal) {
                game.refused.push(refusal)
                throw refusal
            }
            game.sent.push({ at: Date.now(), x, y, kid, lordID: attackInfo.LID, cra: structuredClone(attackInfo) })
            game.held--
            const sent = march({ id: game.nextMarch++, ownerID: OWN, lordID: attackInfo.LID, arrivesAt: Date.now() + 50_000 })
            movements.push(sent)
            setTimeout(() => movements.splice(movements.indexOf(sent), 1), 50_000)
            movementEvents.emit("outgoing", sent)
            return { AAM: { UM: { L: { VIS: 0 } }, M: { KID: kid, TA: [0, x, y], TT: 50, PT: 0 } } }
        },
    }
    const pool = {
        waitForCommanderAvailable: async () => {
            const lordID = 9 + game.taken.length % commanders
            game.taken.push(Date.now())
            game.mostHeld = Math.max(game.mostHeld, ++game.held)
            return { lordID, getEffects: () => effects }
        },
        freeCommander: () => { game.held-- },
        commanderRefused: () => { game.held-- },
    }
    const army = require("../../army.js")
    const { mod } = loadModule("plugins/attack/attackRift.js", {
        bot, items,
        parentPort: { postMessage: message => messages.push(structuredClone(message)), on() {} },
        extra: {
            protocols, "protocols.js": protocols, "./attack.js": attack, "../commander.js": pool,
            "gamePresets.js": { usableArmy: async (options, report) => army.readArmy(options, report) },
        },
    })
    return {
        bot, mod, game, messages, movements, movementEvents, castle,
        /** Every status pill the plugin set, oldest first. */
        pills: () => messages.filter(([type]) => type == ActionType.PluginStatus).map(([, report]) => report),
        /** The Rift card of each status report, oldest first. */
        cards: () => messages.filter(([type]) => type == ActionType.StatusUser).map(([, status]) => status.rift),
        start: (info = {}) => bot.events.emit("eventStart", { EID: 133, BSE: BOSS, BLPP: 0, ...info }),
        stop: () => bot.events.emit("eventStop", { EID: 133 }),
        push: (cmd, obj) => bot.xtHandler.emit(cmd, obj, 0),
    }
}

module.exports = { riftGame, march, BOSS, PORTAL, tool, OWN }
