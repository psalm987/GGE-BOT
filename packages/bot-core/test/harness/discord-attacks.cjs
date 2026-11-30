const { EventEmitter } = require("node:events")
const { Readable } = require("node:stream")
const { loadModule, fakeBot } = require("./load.cjs")
const en = require("../../locales/en.json")

const PNG = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3]
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function underRunner(plugins = {}) {
    const bot = fakeBot({ i18n: { __: key => en[key] ?? String(key) } })
    bot.botConfig.plugins = plugins
    bot.botConfig.ggeConfig = { discordHub: true }
    return bot
}

const KingdomID = { 0: "greatEmpire", 1: "burningSands", 2: "everWinterGlacier", 3: "firePeaks", 4: "stormIslands", stormIslands: 4 }

let nextMovementId = 1
function attack(overrides = {}) {
    return {
        id: nextMovementId++, type: 0, kingdomID: 0, canSeeArmy: false,
        sourceOwner: { ownerID: 1, allianceID: 2, name: "Raider", allianceName: "Wolves" },
        targetOwner: { ownerID: 5, allianceID: 9, name: "Ada", allianceName: "Lambs" },
        sourceAttack: { x: 0, y: 0, extraData: [, , , , , , , "Wolf Den"] },
        targetAttack: { x: 3, y: 4, extraData: [, , , , , , , "Ada's Keep"] },
        left: [], middle: [], right: [], courtyard: [],
        totalTime: 100_000, deltaTime: Date.now(),
        ...overrides,
    }
}

function loadAttackPlugin(name, hub, options, castles = []) {
    const bot = underRunner({ [name]: options })
    bot.playerInfo.alliance = { id: 9 }
    const movementEvents = new EventEmitter()
    const layouts = []
    loadModule(`plugins/discord/${name}.js`, {
        bot, parentPort: hub.port,
        extra: {
            "protocols.js": { movementEvents, KingdomID, castles },
            "imageGen.js": { createLayout: (...waves) => (layouts.push(waves), Readable.from([Buffer.from(PNG)])) },
        },
    })
    return { movementEvents, layouts, bot }
}

function loadWithMovementList(name, hub, options) {
    const bot = underRunner({ [name]: options })
    bot.playerInfo.playerID = 5
    bot.playerInfo.alliance = { id: 9 }
    loadModule(`plugins/discord/${name}.js`, {
        bot, parentPort: hub.port,
        extra: { "imageGen.js": { createLayout: () => Readable.from([Buffer.from(PNG)]) } },
    })
    return ({ id = 42, from = 1, to = 5, army } = {}) => bot.xtHandler.emit("gam", {
        M: [{
            M: { MID: id, T: 0, KID: 0, OID: from, SID: from, TID: to, TT: 600, PT: 100, HBW: -1,
                TA: [1, 3, 4, to, 0, 0, 0, 0, 0, 0, "Ada's Keep"], SA: [1, 0, 0, from, 0, 0, 0, 0, 0, 0, "Wolf Den"] },
            ...(army && { GA: army }),
        }],
        O: [{ OID: 1, N: "Raider", AID: 2, AN: "Wolves" }, { OID: 5, N: "Ada", AID: 9, AN: "Lambs" }],
    }, 0)
}

const visibleArmy = { L: [[10, 50]], M: [], R: [], RW: [] }

module.exports = { PNG, settle, underRunner, KingdomID, attack, loadAttackPlugin, loadWithMovementList, visibleArmy }
