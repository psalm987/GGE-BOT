import { createRequire } from "node:module"
import { describe, expect, test } from "vitest"

const require = createRequire(import.meta.url)
const generals = require("./fixtures/protocol/generals-assign-20261130.json")
const attackScreen = require("./fixtures/protocol/attack-screen-player-20261129.json")
const defence = require("./fixtures/protocol/battle-report-defence-20261130.json")

const nonEmptyNames = lords => lords.map(lord => lord.N).filter(name => name !== "")

describe("the live Generals capture", () => {
    test("a gie entry has no level, because the level sits in the commander's gli entry", () => {
        const [general] = generals.gie_1.reply.payload.G
        expect(Object.keys(general)).toEqual(["GID", "XP", "ST", "IN", "LU", "W", "D", "SIDS", "GASAIDS"])
        expect(generals.gla_2.reply.payload.gli.C[0]).toMatchObject({ ID: 0, GID: general.GID, L: 10, ST: 0 })
    })

    test("gla names the commander by its gli.C id, and -1 unassigns", () => {
        const [unassign, assign] = [generals.gla_1, generals.gla_2]
        expect(unassign.payload).toEqual({ LID: 0, GID: -1 })
        expect(assign.payload).toEqual({ LID: 0, GID: 104 })
        expect(unassign.reply.payload.GID).toBe(-1)
        expect(unassign.reply.payload.gli.C[0]).not.toHaveProperty("L")
        expect(assign.reply.payload.GID).toBe(104)
    })

    test("every commander name in a gla reply is masked", () => {
        for (const call of [generals.gla_1, generals.gla_2]) {
            const { B, C } = call.reply.payload.gli
            expect(new Set([...nonEmptyNames(B), ...nonEmptyNames(C)])).toEqual(new Set(["<commander>"]))
        }
    })
})

describe("the live attack screen on a player's castle", () => {
    const reply = attackScreen.aci_1.reply.payload

    test("the reply has no owner info, so protection is read from the map gaa", () => {
        expect(Object.keys(reply)).toEqual(["KID", "HAWL", "TX", "TY", "SCID", "gaa", "E", "gui", "gli", "AE"])
        expect(Object.keys(reply.gaa)).toEqual(["KID", "uap", "AI"])
    })

    test("gaa.AI is the target area of the request, its castle name is masked, and SCID is our main castle", () => {
        expect(reply.gaa.AI.slice(0, 3)).toEqual([1, attackScreen.aci_1.payload.TX, attackScreen.aci_1.payload.TY])
        expect(reply.gaa.AI[10]).toBe("<castle>")
        expect(reply.SCID).toBe(1000001)
    })

    test("gas follows with the attack presets", () => {
        expect(attackScreen.gas_1.reply.payload.S.map(preset => preset.S)).toEqual([0, 1])
    })
})

describe("the live defence report", () => {
    const log = defence.bls_1.reply.payload
    const [message] = defence.sne_header.MSG

    test("MS is the sne header up to its #, and the log's MT is the message type", () => {
        expect(log.MID).toBe(message[0])
        expect(log.MT).toBe(message[1])
        expect(message[2].split("#")[0]).toBe(log.MS)
    })

    test("AI.X and AI.Y give the defended castle, which is the player's own", () => {
        const own = log.PI[0].AP.find(([, id]) => id == log.DHC)
        expect([log.AI.X, log.AI.Y]).toEqual([own[2], own[3]])
        expect(log.AI.DP).toBe(log.PI[0].OID)
    })

    test("the attacker is a negative id, so it is not a player", () => {
        expect(log.PBI[0][0]).toBeLessThan(0)
        expect(log.PBI[1][0]).toBe(log.AI.DP)
    })
})
