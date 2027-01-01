import { createRequire } from "node:module"
import { afterEach, expect, test, vi } from "vitest"

const require = createRequire(import.meta.url)
const { loadModule, fakeBot } = require("./harness/load.cjs")

afterEach(() => vi.useRealTimers())

const units = [{ wodID: 614, type: "Ladder" }, { wodID: 611, type: "Ram" }]

function account() {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    vi.setSystemTime(1_800_000_000_000)
    const bot = fakeBot()
    bot.playerInfo.playerID = 7
    const { mod } = loadModule("plugins/stock.js", { bot, items: { units } })
    const dcl = C => bot.xtHandler.emit("dcl", { C }, 0)
    return { bot, mod, dcl }
}

test("the catalog marks it hidden", () => {
    expect(loadModule("plugins/stock.js", { mainThread: true }).mod).toEqual({ hidden: true })
})

test("home stock sums the tool across castles, and a kingdom or a castle narrows it", () => {
    const { mod, dcl } = account()
    dcl([
        { KID: 0, AI: [{ AID: 10, AC: [[614, 5]] }, { AID: 11, AC: [[614, 7], [611, 1]] }] },
        { KID: 1, AI: [{ AID: 20, AC: [[614, 100]] }] },
    ])
    expect(mod.toolStock(614).home).toBe(112)
    expect(mod.toolStock(614, { kingdom: 0 }).home).toBe(12)
    expect(mod.toolStock(614, { castle: { kingdom: 1, id: 20 } }).home).toBe(100)
    expect(mod.toolStock(611).total).toBe(1)
})

test("a queue is read into per-tool totals, locked and occupied slots are not free", () => {
    const { mod } = account()
    const queue = mod.parseQueue({ TCT: 120, QS: [
        { P: { WID: 614, AMT: 80 }, SI: { RUT: 1 } },
        { P: [614, 20], SI: { RUT: 1 } },
        { SI: { RUT: 1 } },
        { SI: { RUT: 0 } },
    ] })
    expect(queue).toEqual({ orders: new Map([[614, 100]]), batches: new Map([[614, 2]]), freeSlots: 1, emptySlots: 1, psIdle: true, unknown: false, seconds: 120 })
})

test("queued tools count for half an hour, then drop out so tools that finished aren't counted twice", () => {
    const { mod, dcl } = account()
    dcl([{ KID: 0, AI: [{ AID: 10, AC: [] }] }])
    const castle = { kingdomID: 0, id: 10 }
    mod.noteQueued(castle, 614, 80)
    expect(mod.toolStock(614).queued).toBe(80)
    vi.setSystemTime(Date.now() + 29 * 60_000)
    expect(mod.toolStock(614).queued).toBe(80)
    vi.setSystemTime(Date.now() + 2 * 60_000)
    expect(mod.toolStock(614).queued).toBe(0)
})

test("only our own marches count as travelling, and a kingdom narrows them", () => {
    const { bot, mod } = account()
    const march = (MID, OID, KID, units) => ({ M: { MID, T: 0, KID, OID, SID: OID, TID: 99, TT: 600, PT: 0, TA: [1, 0, 0, 99, 0, 0, 0, 0, 0, 0, "Camp"], SA: [1, 0, 0, 10, 0, 0, 0, 0, 0, 0, "Keep"] }, GA: { L: units, M: [], R: [], RW: [] } })
    bot.xtHandler.emit("gam", { M: [march(1, 7, 0, [[614, 20]]), march(2, 7, 1, [[614, 5]]), march(3, 3, 0, [[614, 900]])], O: [] }, 0)
    expect(mod.toolStock(614).travelling).toBe(25)
    expect(mod.toolStock(614, { kingdom: 1 }).travelling).toBe(5)
})

test("the order in production counts, and an order it can't read makes the queue unknown", () => {
    const { mod } = account()
    expect(mod.parseQueue({ QS: [{ SI: { RUT: 1 } }], PS: { WID: 614, AMT: 30 } })).toMatchObject({ orders: new Map([[614, 30]]), unknown: false })
    expect(mod.parseQueue({ QS: [{ P: { X: 1 } }] }).unknown).toBe(true)
    expect(mod.parseQueue({}).unknown).toBe(true)
    expect(mod.parseQueue({ QS: [], PS: 3 }).unknown).toBe(false)
})

const captured = require("./fixtures/protocol/daily-20261121.json")

test("a queue as the game sent it: the order in production is WID and TUA, and a bare slot with RUT -1 is room", () => {
    const { mod } = account()
    const queue = mod.parseQueue(captured.bup_2.reply.payload.spl)
    expect(queue).toEqual({ orders: new Map([[614, 1]]), batches: new Map([[614, 1]]), freeSlots: 2, emptySlots: 2, psIdle: false, unknown: false, seconds: 57 })
})

test("nothing in production is an empty PS, and a slot with more than its lock state is never counted as room", () => {
    const { mod } = account()
    const idle = mod.parseQueue({ PS: {}, QS: [{ SI: { RUT: -1, VIP: 0 } }, { SI: { RUT: 0, VIP: 0 } }], TCT: 0 })
    expect(idle).toMatchObject({ psIdle: true, emptySlots: 1, unknown: false })
    const filled = mod.parseQueue({ PS: { WID: 614, TUA: 5 }, QS: [{ SI: { RUT: -1, VIP: 0 }, Z: 1 }] })
    expect(filled).toMatchObject({ emptySlots: 0, unknown: true })
    expect(mod.parseQueue({ PS: { WID: 614, TUA: 5 }, QS: [{ SI: { RUT: -1 }, WID: 611, TUA: 9 }] })).toMatchObject({ emptySlots: 0, unknown: false, orders: new Map([[614, 5], [611, 9]]) })
})

test("a queue read answered by another list's push is dropped, not counted", async () => {
    const { bot, mod } = account()
    bot.sendXT = async () => {}
    const read = mod.readQueue({ kingdomID: 0, id: 10 }, 1)
    bot.xtHandler.emit("spl", { PS: {}, QS: [], RM: 0, TCT: 0, LID: 0 }, 0)
    expect(await read).toBeUndefined()
})

const workshop = { LID: 1, PS: { WID: 614, TUA: 5 }, QS: [{ SI: { RUT: -1, VIP: 0 } }, { SI: { RUT: 0, VIP: 0 } }], TCT: 40 }
const joinCastle10 = bot => bot.xtHandler.emit("jaa", { KID: 0, grc: { KID: 0, AID: 10 }, gca: {}, spl1: workshop }, 0)
const spls = bot => bot.sent.filter(([cmd]) => cmd == "spl")

test("a queue the castle's join carried is read from the join, with no spl sent", async () => {
    const { bot, mod, dcl } = account()
    dcl([{ KID: 0, AI: [{ AID: 10, AC: [] }] }])
    joinCastle10(bot)
    expect(await mod.readQueue({ kingdomID: 0, id: 10 }, 1)).toEqual({ batches: new Map([[614, 1]]), freeSlots: 1, emptySlots: 1, psIdle: false, seconds: 40, unknown: false })
    expect(spls(bot)).toEqual([])
    expect(mod.toolStock(614).queued).toBe(5)
})

test("once the bot queues an order there, or the game pushes a change to the list, the queue is asked for with spl", async () => {
    const answer = bot => setTimeout(() => bot.xtHandler.emit("spl", { ...workshop, PS: {} }, 0), 1)
    for (const change of [
        (mod) => mod.noteQueued({ kingdomID: 0, id: 10 }, 614, 80, 1),
        (mod, bot) => bot.xtHandler.emit("spl", { LID: 1, PS: {}, QS: [] }, 0),
    ]) {
        const { bot, mod } = account()
        joinCastle10(bot)
        vi.setSystemTime(Date.now() + 1000)
        change(mod, bot)
        const read = mod.readQueue({ kingdomID: 0, id: 10 }, 1)
        answer(bot)
        await vi.advanceTimersByTimeAsync(5)
        expect(await read).toMatchObject({ psIdle: true })
        expect(spls(bot)).toEqual([["spl", { LID: 1 }]])
    }
})

test("a list the join didn't carry is asked for with spl", async () => {
    const { bot, mod } = account()
    joinCastle10(bot)
    const read = mod.readQueue({ kingdomID: 0, id: 10 }, 0)
    setTimeout(() => bot.xtHandler.emit("spl", { LID: 0, PS: {}, QS: [] }, 0), 1)
    await vi.advanceTimersByTimeAsync(5)
    expect(await read).toMatchObject({ psIdle: true })
    expect(spls(bot)).toEqual([["spl", { LID: 0 }]])
})
