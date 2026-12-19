import { randomUUID } from "node:crypto"
import { eq, sql } from "drizzle-orm"
import type pg from "pg"
import { afterAll, afterEach, beforeAll, expect, test } from "vitest"
import type { StoreRequest, StoreShop, StoreWorkerAnswer } from "@gge/contracts"
import { auditLog, botStatus, CHANNELS, claimStoreRequest, closeStoreRequest, storeNames, storeRequests } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

const WAIT = { takenMs: 300, answerMs: 1200, pollMs: 20 }
const SHOP: StoreShop = {
    id: "blacksmith", services: [], endsAt: 1_766_000_000_000,
    tabs: [{ id: "goldToken", balance: 132_188, canBuy: true, items: [{ pid: 3021, amount: 2, price: 1, maxPerClick: null }] }],
}
const GOLD = { shop: "blacksmith" as const, tab: "goldToken", pid: 3021, quantity: 2, expectedPrice: 1 }
const BOUGHT: StoreWorkerAnswer = { kind: "trade", result: { ok: true, balanceAfter: 132_186 } }

const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)

let api: Api
let listener: pg.PoolClient
let runnerUp = true
/** What the runner ends a request with: the worker's answer, `stopped` as when it finds no worker, or nothing. */
let bot: (request: StoreRequest) => StoreWorkerAnswer | "stopped" | undefined
let asked: { id: string; request: StoreRequest }[] = []

beforeAll(async () => {
    api = await startApi({}, { storeWait: WAIT })
    listener = await api.db.$pool.connect()
    listener.on("notification", ({ channel, payload }) => {
        if (channel !== CHANNELS.store || !runnerUp)
            return
        void (async () => {
            const claimed = await claimStoreRequest(api.db, payload!)
            if (!claimed)
                return
            asked.push({ id: claimed.id, request: claimed.request })
            const answer = bot(claimed.request)
            if (answer)
                await closeStoreRequest(api.db, claimed.id, answer === "stopped" ? { end: "stopped" } : { end: "answered", answer })
        })()
    })
    await listener.query(`listen ${CHANNELS.store}`)
})
afterAll(async () => {
    listener.release(true)
    await api.close()
})
afterEach(() => {
    runnerUp = true
    asked = []
    bot = () => undefined
})

async function playerWithBot(state: "running" | "stopped" = "running") {
    const p = await api.player()
    const userId = (await p.api.auth.me())!.id
    const account = await p.api.accounts.create({ name: `acc-${randomUUID().slice(0, 8)}`, serverId: 26, password: "pw", externalEvent: false, plugins: {} } as never)
    await api.db.insert(botStatus).values({ accountId: account.id, actualState: state }).onConflictDoUpdate({ target: botStatus.accountId, set: { actualState: state } })
    return { ...p, userId, accountId: account.id }
}
type Player = Awaited<ReturnType<typeof playerWithBot>>

const storeAudits = async ({ accountId }: Player) =>
    (await api.db.select().from(auditLog).where(eq(auditLog.targetId, accountId)).orderBy(auditLog.id)).filter(row => row.action.startsWith("store."))
const requests = ({ accountId }: Player) => api.db.select().from(storeRequests).where(eq(storeRequests.accountId, accountId))
const buy = (p: Player, requestId = randomUUID(), order = GOLD) => p.api.store.buy({ accountId: p.accountId, requestId, ...order })

test("a player who hasn't confirmed their email can't use the Store", async () => {
    const newcomer = await api.signup()
    expect(await refusal(newcomer.api.store.read({ accountId: randomUUID(), shop: "armourer" }))).toBe("FORBIDDEN EMAIL_VERIFY_REQUIRED")
    expect(await refusal(newcomer.api.store.buy({ accountId: randomUUID(), requestId: randomUUID(), ...GOLD }))).toBe("FORBIDDEN EMAIL_VERIFY_REQUIRED")
})

test("someone else's account answers exactly as an account that doesn't exist, and nothing is queued or audited", async () => {
    const owner = await playerWithBot()
    const other = await playerWithBot()
    for (const accountId of [owner.accountId, randomUUID()]) {
        expect(await refusal(other.api.store.read({ accountId, shop: "blacksmith" }))).toBe("NOT_FOUND ACCOUNT_NOT_FOUND")
        expect(await refusal(other.api.store.buy({ accountId, requestId: randomUUID(), ...GOLD }))).toBe("NOT_FOUND ACCOUNT_NOT_FOUND")
        expect(await refusal(other.api.store.hire({ accountId, requestId: randomUUID(), service: "food", expectedPrice: 157 }))).toBe("NOT_FOUND ACCOUNT_NOT_FOUND")
    }
    expect(await requests(owner)).toEqual([])
    expect(await storeAudits(owner)).toEqual([])
    expect(asked).toEqual([])
})

test("a stopped bot refuses a buy as stopped without asking the runner, and the attempt is still audited", async () => {
    const p = await playerWithBot("stopped")
    expect(await refusal(buy(p))).toBe("CONFLICT BOT_STOPPED")
    expect(asked).toEqual([])
    expect(await requests(p)).toEqual([])
    expect((await storeAudits(p)).map(row => [row.action, row.actorId, row.meta])).toMatchObject([["store.buy", p.userId, { ...GOLD, outcome: "botStopped" }]])
})

test("a stopped bot's read still goes to the runner, which answers with the lists another bot on the server saw", async () => {
    const p = await playerWithBot("stopped")
    const shared: StoreShop = { ...SHOP, tabs: SHOP.tabs.map(tab => ({ ...tab, canBuy: false })), shared: { seenAt: 1_765_990_000_000 } }
    bot = () => ({ kind: "read", shop: shared })
    expect(await p.api.store.read({ accountId: p.accountId, shop: "blacksmith" })).toEqual(shared)
    expect(asked.map(a => a.request)).toEqual([{ kind: "read", shop: "blacksmith" }])
    expect(await storeAudits(p)).toEqual([])
})

test("a stopped bot's read the runner has no lists for says the bot is stopped", async () => {
    const p = await playerWithBot("stopped")
    bot = () => "stopped"
    expect(await refusal(p.api.store.read({ accountId: p.accountId, shop: "kingsMarket" }))).toBe("CONFLICT BOT_STOPPED")
})

test("a read returns the shop as the bot read it", async () => {
    const p = await playerWithBot()
    bot = () => ({ kind: "read", shop: SHOP })
    expect(await p.api.store.read({ accountId: p.accountId, shop: "blacksmith" })).toEqual(SHOP)
    expect(asked.map(a => a.request)).toEqual([{ kind: "read", shop: "blacksmith" }])
    expect(await storeAudits(p)).toEqual([])
})

test("a buy reaches the bot once, returns its result, and leaves one audit row saying who bought what and how it ended", async () => {
    const p = await playerWithBot()
    bot = () => BOUGHT
    const requestId = randomUUID()
    expect(await buy(p, requestId)).toEqual({ status: "done", result: { ok: true, balanceAfter: 132_186 } })
    expect(asked).toEqual([{ id: requestId, request: { kind: "buy", ...GOLD } }])
    expect((await storeAudits(p)).map(({ actorId, action, targetType, targetId, meta }) => ({ actorId, action, targetType, targetId, meta }))).toEqual([{
        actorId: p.userId, action: "store.buy", targetType: "account", targetId: p.accountId,
        meta: { requestId, shop: "blacksmith", tab: "goldToken", pid: 3021, quantity: 2, expectedPrice: 1, outcome: "bought" },
    }])
})

test("the bot's refusal comes back as it is, and the audit row carries its reason and the game's code", async () => {
    const p = await playerWithBot()
    bot = () => ({ kind: "trade", result: { ok: false, reason: "refused", code: "NOT_ENOUGH_CURRENCY" } })
    expect(await buy(p)).toEqual({ status: "done", result: { ok: false, reason: "refused", code: "NOT_ENOUGH_CURRENCY" } })
    expect((await storeAudits(p)).map(row => row.meta)).toMatchObject([{ outcome: "refused", code: "NOT_ENOUGH_CURRENCY" }])
})

test("a hire goes through the same way and is audited as a hire", async () => {
    const p = await playerWithBot()
    bot = () => ({ kind: "trade", result: { ok: false, reason: "priceUnknown" } })
    expect(await p.api.store.hire({ accountId: p.accountId, requestId: randomUUID(), service: "food", expectedPrice: 157 })).toEqual({ status: "done", result: { ok: false, reason: "priceUnknown" } })
    expect(asked.map(a => a.request)).toEqual([{ kind: "hire", service: "food", expectedPrice: 157 }])
    expect((await storeAudits(p)).map(row => [row.action, row.meta])).toMatchObject([["store.hire", { service: "food", expectedPrice: 157, outcome: "priceUnknown" }]])
})

test("a buy the bot hasn't answered in time answers unknown, and the same press sent again reads the real outcome without a second purchase", async () => {
    const p = await playerWithBot()
    const requestId = randomUUID()
    expect(await buy(p, requestId)).toEqual({ status: "unknown" })
    expect(await storeAudits(p), "not audited until it ends").toEqual([])

    expect(await buy(p, requestId), "still out").toEqual({ status: "unknown" })
    await closeStoreRequest(api.db, requestId, { end: "answered", answer: BOUGHT })
    expect(await buy(p, requestId)).toEqual({ status: "done", result: { ok: true, balanceAfter: 132_186 } })
    expect(asked).toHaveLength(1)
    expect((await storeAudits(p)).map(row => row.meta)).toMatchObject([{ requestId, outcome: "bought" }])
})

test("a buy the bot lost answers unknown and is audited as unknown", async () => {
    const p = await playerWithBot()
    const requestId = randomUUID()
    const answer = buy(p, requestId)
    await expect.poll(() => asked.length).toBe(1)
    await closeStoreRequest(api.db, requestId, { end: "lost" })
    expect(await answer).toEqual({ status: "unknown" })
    expect((await storeAudits(p)).map(row => row.meta)).toMatchObject([{ requestId, outcome: "unknown" }])
})

test("while one purchase is out, a second for the same account is refused as busy and audited, and another account is not held up", async () => {
    const p = await playerWithBot()
    const other = await playerWithBot()
    const first = randomUUID()
    expect(await buy(p, first)).toEqual({ status: "unknown" })
    expect(await refusal(buy(p))).toBe("CONFLICT STORE_BUSY")
    expect(await refusal(p.api.store.hire({ accountId: p.accountId, requestId: randomUUID(), service: "food", expectedPrice: 157 }))).toBe("CONFLICT STORE_BUSY")
    expect(asked).toHaveLength(1)
    expect((await storeAudits(p)).map(row => [row.action, (row.meta as { outcome: string }).outcome])).toEqual([["store.buy", "busy"], ["store.hire", "busy"]])

    bot = () => BOUGHT
    expect((await buy(other)).status).toBe("done")
    await closeStoreRequest(api.db, first, { end: "answered", answer: BOUGHT })
    expect((await buy(p)).status, "free again once the first ended").toBe("done")
})

test("a read is not held up by a purchase that is out", async () => {
    const p = await playerWithBot()
    expect(await buy(p)).toEqual({ status: "unknown" })
    bot = () => ({ kind: "read", shop: SHOP })
    expect(await p.api.store.read({ accountId: p.accountId, shop: "blacksmith" })).toEqual(SHOP)
})

test("a sixth purchase for one account inside a minute is refused and audited, and never reaches the bot", async () => {
    const p = await playerWithBot()
    bot = () => BOUGHT
    for (let n = 0; n < 5; n++)
        expect((await buy(p)).status).toBe("done")
    expect(await refusal(buy(p))).toBe("TOO_MANY_REQUESTS RATE_LIMITED")
    expect(asked).toHaveLength(5)
    expect((await storeAudits(p)).map(row => (row.meta as { outcome: string }).outcome)).toEqual(["bought", "bought", "bought", "bought", "bought", "rateLimited"])
})

test("reads are limited more loosely, per account", async () => {
    const p = await playerWithBot()
    bot = () => ({ kind: "read", shop: SHOP })
    const read = () => refusal(p.api.store.read({ accountId: p.accountId, shop: "blacksmith" }))
    expect(new Set(await Promise.all(Array.from({ length: 30 }, read)))).toEqual(new Set(["ok"]))
    expect(await read()).toBe("TOO_MANY_REQUESTS RATE_LIMITED")
})

test("with the runner down a buy answers that the bot is stopped, and the request can never be sent afterwards", async () => {
    const p = await playerWithBot()
    runnerUp = false
    const requestId = randomUUID()
    expect(await refusal(buy(p, requestId))).toBe("CONFLICT BOT_STOPPED")
    expect(await refusal(p.api.store.read({ accountId: p.accountId, shop: "blacksmith" }))).toBe("CONFLICT BOT_STOPPED")
    expect(await claimStoreRequest(api.db, requestId), "a runner that comes back").toBeUndefined()
    expect((await storeAudits(p)).map(row => row.meta)).toMatchObject([{ requestId, outcome: "botStopped" }])
    expect(await refusal(buy(p, requestId)), "the same press again").toBe("CONFLICT BOT_STOPPED")
    expect(await storeAudits(p)).toHaveLength(1)
})

test("a read the bot doesn't answer in time is reported as slow", async () => {
    const p = await playerWithBot()
    expect(await refusal(p.api.store.read({ accountId: p.accountId, shop: "blacksmith" }))).toBe("SERVICE_UNAVAILABLE STORE_SLOW")
})

test("a press id sent again with a different order is refused, by its owner or anyone else, and buys nothing", async () => {
    const p = await playerWithBot()
    const thief = await playerWithBot()
    bot = () => BOUGHT
    const requestId = randomUUID()
    expect((await buy(p, requestId)).status).toBe("done")
    expect(await refusal(buy(p, requestId, { ...GOLD, quantity: 50 }))).toBe("CONFLICT STORE_REQUEST_REUSED")
    expect(await refusal(buy(thief, requestId))).toBe("CONFLICT STORE_REQUEST_REUSED")
    expect(asked).toHaveLength(1)
})

test("a request the API lost track of stops holding the account once the runner can no longer take it", async () => {
    const p = await playerWithBot()
    const stuck = randomUUID()
    await api.db.insert(storeRequests).values({ id: stuck, userId: p.userId, accountId: p.accountId, request: { kind: "buy", ...GOLD }, createdAt: sql`now() - interval '11 seconds'` })
    bot = () => BOUGHT
    expect((await buy(p)).status).toBe("done")
    expect((await api.db.select().from(storeRequests).where(eq(storeRequests.id, stuck)))[0]!.outcome).toEqual({ end: "unheard" })
})

test("an order that isn't one is refused before anything else", async () => {
    const p = await playerWithBot()
    for (const order of [{ ...GOLD, quantity: 0 }, { ...GOLD, quantity: 1.5 }, { ...GOLD, expectedPrice: -1 }, { ...GOLD, shop: "bazaar" }])
        expect(await refusal(buy(p, randomUUID(), order as never))).toBe("BAD_REQUEST undefined")
    expect(await refusal(p.api.store.buy({ accountId: p.accountId, requestId: "again", ...GOLD }))).toBe("BAD_REQUEST undefined")
    expect(await requests(p)).toEqual([])
})

test("the Store's names come in the player's language, in English where the game has none", async () => {
    const p = await playerWithBot()
    await api.db.delete(storeNames)
    await api.db.insert(storeNames).values([
        { kind: "currency", key: "goldToken", nameKey: "currency_name_goldToken", name: "Gold pieces", names: { en: "Gold pieces", it: "Pezzi d'oro" } },
        { kind: "currency", key: "rubies", nameKey: "gold", name: "Rubies", names: { en: "Rubies" } },
        { kind: "package", key: "28", nameKey: "ladder_name", name: "Scaling ladder", names: { en: "Scaling ladder", it: "Scala" } },
    ])
    const names = await p.api.store.names({ locale: "it" })
    expect(names.currencies.sort((a, b) => a.currency.localeCompare(b.currency))).toEqual([{ currency: "goldToken", name: "Pezzi d'oro" }, { currency: "rubies", name: "Rubies" }])
    expect(names.packages).toEqual([{ pid: 28, name: "Scala" }])
})

test("the account's status carries every balance of the bot's last report, and leaves out what the game hasn't said", async () => {
    const p = await playerWithBot()
    await api.db.update(botStatus).set({ resources: { cash: 5, resources: { coins: 50_000, rubies: 203_255, goldToken: 132_188, silverToken: 0, xmasLTPEToken: 40, riftCoin: null } } }).where(eq(botStatus.accountId, p.accountId))
    const [account] = await p.api.accounts.list()
    expect(account!.status!.storeBalances).toEqual({ coins: 50_000, rubies: 203_255, goldToken: 132_188, silverToken: 0, xmasLTPEToken: 40 })
})
