import { createRequire } from "node:module"
import { expect, test, vi } from "vitest"
import { StoreReply } from "@gge/contracts"

const require = createRequire(import.meta.url)
const { loadModule } = require("./harness/load.cjs")
const { Store: ACTION, StatusUser } = require("../actions.json")

const SHOP = { id: "armourer", tabs: [], services: [] }
const ID = "0b0e4a3e-6f0e-4f43-9d55-0d3c1f6b7a10"

function desk(shops) {
    const posted = []
    const listeners = []
    const parentPort = { postMessage: message => posted.push(message), on: (event, listener) => event == "message" && listeners.push(listener) }
    loadModule("storeDesk.js", { parentPort, extra: { "shops.js": shops } })
    const send = message => listeners.forEach(listener => listener(message))
    return {
        send, posted,
        async ask(request) {
            send([ACTION, { id: ID, request }])
            await vi.waitFor(() => expect(posted).toHaveLength(1))
            return posted[0]
        },
    }
}

test("a read answers with the shop as shops.js reads it, under the ask's id", async () => {
    const readShop = vi.fn(async () => SHOP)
    const [action, reply] = await desk({ readShop }).ask({ kind: "read", shop: "armourer" })
    expect(readShop).toHaveBeenCalledWith("armourer")
    expect(action).toBe(ACTION)
    expect(StoreReply.parse(reply)).toEqual({ id: ID, answer: { kind: "read", shop: SHOP } })
})

test("a read of a shop the bot's table lacks answers with no shop", async () => {
    const [, reply] = await desk({ readShop: async () => undefined }).ask({ kind: "read", shop: "samurai" })
    expect(StoreReply.parse(reply).answer).toEqual({ kind: "read", shop: null })
})

test("a buy goes to shops.buy once with the tab, package, quantity and price, and its result comes back", async () => {
    const buy = vi.fn(async () => ({ ok: true, balanceAfter: 90 }))
    const [, reply] = await desk({ buy }).ask({ kind: "buy", shop: "blacksmith", tab: "gold", pid: 3021, quantity: 2, expectedPrice: 1 })
    expect(buy.mock.calls).toEqual([["blacksmith", "gold", 3021, 2, 1]])
    expect(StoreReply.parse(reply).answer).toEqual({ kind: "trade", result: { ok: true, balanceAfter: 90 } })
})

test("a hire goes to shops.hire once with the service and price, and a refusal comes back as it is", async () => {
    const hire = vi.fn(async () => ({ ok: false, reason: "priceUnknown" }))
    const [, reply] = await desk({ hire }).ask({ kind: "hire", service: "food", expectedPrice: 157 })
    expect(hire.mock.calls).toEqual([["food", 157]])
    expect(StoreReply.parse(reply).answer).toEqual({ kind: "trade", result: { ok: false, reason: "priceUnknown" } })
})

test("a purchase that throws answers noReply, because it may have gone out", async () => {
    const [, reply] = await desk({ buy: async () => { throw new Error("socket closed") } }).ask({ kind: "buy", shop: "armourer", tab: "coins", pid: 28, quantity: 1, expectedPrice: 220 })
    expect(StoreReply.parse(reply).answer).toEqual({ kind: "trade", result: { ok: false, reason: "noReply", code: "socket closed" } })
})

test("a read that throws posts nothing, since the runner gives up on it by itself", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {})
    const { send, posted } = desk({ readShop: async () => { throw new Error("no offers") } })
    send([ACTION, { id: ID, request: { kind: "read", shop: "kingsMarket" } }])
    await vi.waitFor(() => expect(debug).toHaveBeenCalledWith("storeReadFailed", "no offers"))
    expect(posted).toEqual([])
    debug.mockRestore()
})

test("the runner's other messages are not the desk's", async () => {
    const readShop = vi.fn(async () => SHOP)
    const { send, posted } = desk({ readShop })
    send([StatusUser])
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(readShop).not.toHaveBeenCalled()
    expect(posted).toEqual([])
})
