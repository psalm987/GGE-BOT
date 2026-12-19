const { parentPort } = require("node:worker_threads")
const { Store: ACTION, ShopListed: LISTED } = require("./actions.json")
const { events } = require("./ggeBot.js")
const shops = require("./shops.js")
const { SHOPS } = require("./shopTable.js")
const { idList } = require("./shopView.js")

const SHOP_EVENTS = new Set(Object.values(SHOPS).flatMap(shop => shop.event ?? []))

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

/** A shop's lists are the same for every account on the server, so the runner keeps them for the Store of a stopped bot. */
events.on("eventStart", entry => {
    const eventId = Number(entry?.EID)
    const secondsLeft = Number(entry?.RS)
    if (SHOP_EVENTS.has(eventId) && secondsLeft > 0)
        parentPort.postMessage([LISTED, { eventId, endsAt: Math.round(Date.now() + secondsLeft * 1000), entry: { PIDS: idList(entry.PIDS, ",") } }])
})
