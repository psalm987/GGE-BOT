const { loadModule, fakeBot } = require("./load.cjs")
const fixture = require("../fixtures/protocol/attack-screen-player-20261129.json")
const berimond = require("../fixtures/protocol/berimond-kingdom.json")
const realPlan = require("../../playerAttackPlan.js")
const err = require("../../err.json")

const codeOf = name => Number(Object.keys(err).find(code => err[code] == name))
const SOURCE = { id: 1000001, x: 100, y: 100 }
const TARGET = { x: 200, y: 200, ownerID: 2000002 }

const items = {
    units: [
        { wodID: 546, type: "Archer", role: "ranged", fightType: "0", foodSupply: "1" },
        { wodID: 614, type: "Ladder", toolCategory: "1", typ: "Attack", wallBonus: "10", slotTypes: "1,2" },
    ],
}

const profileRow = (extra = {}) => ({ playerState: 1, playerKingdom: 0, playerX: TARGET.x, playerY: TARGET.y, playerCastleType: 0, sourceCastle: { kingdom: 0, id: -1 },
    playerCommander: 1, playerGeneral: 104, playerPreset: 2, playerWaves: 3, playerTimes: 1, ...extra })

const presetsReply = () => ({ S: [{ S: 1, A: JSON.stringify([[614, 10], [614, 5], [614, 5], [546, 100], [546, 50], [546, 50]]), SN: "Preset 2" }] })

function playerAttackGame({ options = {}, confirmed = false, owners = {}, refuse = () => undefined, generals = [104], carrying = -1, targets, stock } = {}) {
    const messages = []
    const game = { attacks: [], assigned: [], owners: new Map(), commanders: [{ ID: 0, WID: 2, VIS: 0, GID: carrying, L: 10, ST: 0 }, { ID: 3, WID: 2, VIS: 1, GID: -1 }], stock: new Map(stock ?? [[546, 5000], [614, 1000]]) }
    const peace = { ...owners }
    const bot = fakeBot()
    bot.playerInfo.level = 70
    bot.playerInfo.playerID = 2000001
    bot.botConfig.plugins = {
        attack: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "3500" },
        attackCastleLords: {
            state: true, filename: "plugins/attack/attackCastleLords", playerLogOnly: true, maxPerDay: 5, horse: 0, commanderWhiteList: "",
            profiles: [profileRow()], ...options,
        },
    }
    const reply = (cmd, payload, result = 0) => setTimeout(() => bot.xtHandler.emit(cmd, payload, result), 5)
    const spot = p => `${p.AX1 ?? p.TX}:${p.AY1 ?? p.TY}`
    const known = targets ?? [`${TARGET.x}:${TARGET.y}`]
    const record = (x, y) => [1, x, y, 1000005, TARGET.ownerID, 1, 1, 1, 0, 0, "<castle>", 0, 0, -1, -1, -1, 0, 0, [], 0]
    const inventory = () => [...game.stock].filter(([, n]) => n > 0)

    function answer(cmd, p) {
        const refusal = refuse(cmd, p)
        if (refusal)
            return reply(cmd, {}, codeOf(refusal))
        switch (cmd) {
            case "gaa": {
                if (!known.includes(spot(p)))
                    return reply("gaa", { KID: 0, AI: [], OI: [], uap: { KID: 0, NS: -1, PMS: -1, PMT: 0 } })
                const [x, y] = [p.AX1, p.AY1]
                return reply("gaa", {
                    KID: 0, AI: [record(x, y)], uap: { KID: 0, NS: peace.own ?? -1, PMS: -1, PMT: 0 },
                    OI: [{ OID: TARGET.ownerID, N: "<player>", L: 60, LL: 0, DUM: 0, RPT: peace.target ?? -1, RNP: peace.noob ?? -1 }],
                })
            }
            case "gie":
                return reply("gie", { G: generals.map(GID => ({ GID, SIDS: [], GASAIDS: [] })) })
            case "gli":
                return reply("gli", { B: [], C: game.commanders })
            case "gas":
                return reply("gas", presetsReply())
            case "gla": {
                game.assigned.push(p)
                game.commanders.find(c => c.ID == p.LID).GID = p.GID
                return reply("gla", { gli: { B: [], C: structuredClone(game.commanders) }, GID: p.GID })
            }
            case "aci":
                return reply("aci", { ...structuredClone(fixture.aci_1.reply.payload), TX: p.TX, TY: p.TY, SCID: SOURCE.id,
                    gaa: { KID: 0, uap: { KID: 0, NS: -1, PMS: -1, PMT: 0 }, AI: record(p.TX, p.TY) }, gui: { I: inventory() }, gli: { B: [], C: [] }, AE: [] })
            case "cra": {
                for (const wave of p.A)
                    for (const side of ["L", "M", "R"])
                        for (const [wod, n] of [...wave[side].U, ...wave[side].T])
                            if (wod > 0)
                                game.stock.set(wod, game.stock.get(wod) - n)
                game.attacks.push(p)
                const answered = structuredClone(berimond.cra_1.reply.payload)
                answered.AAM.M.KID = 0
                answered.AAM.M.TA = record(p.TX, p.TY)
                answered.AAM.UM.L.ID = p.LID
                return reply("cra", answered)
            }
            case "dcl":
                return reply("dcl", { C: [] })
            default:
                return undefined
        }
    }
    bot.sendXT = async (cmd, params) => {
        const payload = JSON.parse(params)
        bot.sent.push([cmd, payload])
        answer(cmd, payload)
    }

    const pool = { handedOut: [], freed: [], refused: [] }
    const commander = {
        waitForCommanderAvailable: async (_, filter) => {
            const entry = game.commanders[0]
            const lord = { lordID: entry.ID, lordPosition: entry.VIS, generalID: entry.GID, getEffects: () => ({}) }
            if (filter && !filter(lord))
                return new Promise(() => {})
            pool.handedOut.push(lord.lordID)
            return lord
        },
        freeCommander: id => pool.freed.push(id),
        commanderRefused: id => pool.refused.push(id),
        parseWhitelist: list => [, 0, ""].includes(list) ? list : String(list).split(/[,;]/).map(n => Number(n) - 1),
    }
    const plan = confirmed ? { ...realPlan, PLAYER_ATTACK_CONFIRMED: true } : realPlan

    const { mod } = loadModule("plugins/attack/attackCastleLords.js", {
        bot, items,
        parentPort: { postMessage: message => messages.push(structuredClone(message)), on() {} },
        extra: { "../commander.js": commander, "playerAttackPlan.js": plan },
    })
    const protocols = require("../../protocols.js")
    const unitsOf = list => list.map(([wodID, amount]) => ({ unitInfo: items.units.find(u => u.wodID == wodID), amount }))
    protocols.castles.length = 0
    protocols.castles.push({ id: SOURCE.id, kingdomID: 0, name: "Keep", areaInfo: { type: protocols.AreaType.mainCastle, x: SOURCE.x, y: SOURCE.y }, unitInventory: unitsOf(inventory()) })
    const start = () => {
        bot.xtHandler.emit("gli", { B: [], C: game.commanders }, 0)
        bot.xtHandler.emit("gie", { G: generals.map(GID => ({ GID })) }, 0)
        bot.events.emit("load")
    }
    return { bot, game, mod, messages, pool, peace, start, protocols }
}

module.exports = { playerAttackGame, profileRow, TARGET, SOURCE }
