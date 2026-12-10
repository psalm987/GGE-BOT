const { parentPort } = require("node:worker_threads")
const { Store: ACTION } = require("./actions.json")
const shops = require("./shops.js")

const ANSWERS = {
    read: async ({ shop }) => ({ kind: "read", shop: await shops.readShop(shop) ?? null }),
    buy: async ({ shop, tab, pid, quantity, expectedPrice }) => ({ kind: "trade", result: await shops.buy(shop, tab, pid, quantity, expectedPrice) }),
    hire: async ({ service, expectedPrice }) => ({ kind: "trade", result: await shops.hire(service, expectedPrice) }),
}

async function answerOf(request) {
    try {
        return await ANSWERS[request.kind](request)
    } catch (error) {
        if (request.kind == "read")
            throw error
        return { kind: "trade", result: { ok: false, reason: "noReply", code: String(error?.message ?? error).slice(0, 100) } }
    }
}

parentPort.on("message", ([type, ask]) => {
    if (type != ACTION)
        return
    answerOf(ask.request).then(
        answer => parentPort.postMessage([ACTION, { id: ask.id, answer }]),
        error => console.debug("storeReadFailed", String(error?.message ?? error)),
    )
})
