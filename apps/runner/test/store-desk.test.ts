import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"
import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, expect, inject, test } from "vitest"
import type { StoreRequest, StoreShop } from "@gge/contracts"
import { auditLog, botStatus, CHANNELS, createDb, gameAccounts, openStoreRequest, readStoreRequest, servers, serverShopEvents, storeRequests, users, type Db } from "@gge/db"
import { prunes } from "../src/maintenance.ts"
import type { ShopData } from "../src/shop-data.ts"
import { StoreDesk } from "../src/store-desk.ts"

const require = createRequire(import.meta.url)
const capture = require("@gge/bot-core/test/fixtures/protocol/sei-shops-20261219.json") as {
    sei: { EID: number; PIDS: string }[]; events: { eventID: string }[]; packages: { packageID: string }[]
}
const SHOP_DATA: ShopData = {
    packages: new Map(capture.packages.map(row => [Number(row.packageID), row])),
    eventRows: new Map(capture.events.map(row => [Number(row.eventID), row])),
    caps: new Map([["imperialDucat", 2_000]]),
}
const pidsOf = (eventId: number) => capture.sei.find(entry => entry.EID === eventId)!.PIDS.split(",").map(Number)

const ACTION = 33
const SHOP: StoreShop = { id: "armourer", tabs: [], services: [] }
const READ: StoreRequest = { kind: "read", shop: "armourer" }
const BUY: StoreRequest = { kind: "buy", shop: "blacksmith", tab: "gold", pid: 3021, quantity: 2, expectedPrice: 1 }
const BOUGHT = { kind: "trade" as const, result: { ok: true as const, balanceAfter: 90 } }

let db: Db
let userId: string
let accountId: string

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
})
afterAll(() => db.$pool.end())

beforeEach(async () => {
    const [owner] = await db.insert(users).values({ username: `store-${randomUUID()}`, passwordHash: "x" }).returning()
    userId = owner!.id
    const [account] = await db.insert(gameAccounts).values({ ownerId: userId, name: `acc-${randomUUID()}`, serverId: 26, passwordSealed: Buffer.from("x") }).returning()
    accountId = account!.id
})

function worker() {
    const asks: { id: string; request: StoreRequest }[] = []
    return { asks, postMessage: ([action, ask]: [number, { id: string; request: StoreRequest }]) => { expect(action).toBe(ACTION); asks.push(ask) } }
}
type FakeWorker = ReturnType<typeof worker>

const deskFor = (bot: () => FakeWorker | undefined, relayMs = { read: 5000, trade: 5000 }, { shopData = (): ShopData | undefined => SHOP_DATA } = {}) =>
    new StoreDesk({ db, workerOf: id => id === accountId ? bot() as never : undefined, shopData, relayMs })

async function ask(request: StoreRequest) {
    const id = randomUUID()
    expect((await openStoreRequest(db, { id, userId, accountId, request })).as).toBe("opened")
    return id
}
const outcomeOf = async (id: string) => (await readStoreRequest(db, id))?.outcome
const audits = () => db.select({ action: auditLog.action, actorId: auditLog.actorId, meta: auditLog.meta }).from(auditLog).where(eq(auditLog.targetId, accountId)).orderBy(auditLog.id)

test("a read is relayed to the account's worker under its id, and the worker's answer ends it", async () => {
    const bot = worker()
    const desk = deskFor(() => bot)
    const id = await ask(READ)
    await desk.take(id)
    expect(bot.asks).toEqual([{ id, request: READ }])
    expect(await outcomeOf(id)).toBeNull()

    desk.answer(bot as never, { id, answer: { kind: "read", shop: SHOP } })
    await desk.flush()
    expect(await outcomeOf(id)).toEqual({ end: "answered", answer: { kind: "read", shop: SHOP } })
    expect(await audits(), "a read is not audited").toEqual([])
})

test("a buy's answer ends it and writes one audit row with who, what and the outcome", async () => {
    const bot = worker()
    const desk = deskFor(() => bot)
    const id = await ask(BUY)
    await desk.take(id)
    desk.answer(bot as never, { id, answer: BOUGHT })
    desk.answer(bot as never, { id, answer: BOUGHT })
    await desk.flush()
    expect(await outcomeOf(id)).toEqual({ end: "answered", answer: BOUGHT })
    expect(await audits()).toEqual([{ action: "store.buy", actorId: userId, meta: { requestId: id, shop: "blacksmith", tab: "gold", pid: 3021, quantity: 2, expectedPrice: 1, outcome: "bought" } }])
})

test("a wake-up that comes twice, or again after the answer, sends the purchase once", async () => {
    const bot = worker()
    const desk = deskFor(() => bot)
    const id = await ask(BUY)
    await Promise.all([desk.take(id), desk.take(id), desk.take(id)])
    expect(bot.asks).toHaveLength(1)
    desk.answer(bot as never, { id, answer: BOUGHT })
    await desk.flush()
    await desk.take(id)
    expect(bot.asks).toHaveLength(1)
})

test("a restarted runner ends what the last one's workers held as lost, and never sends it again", async () => {
    const before = worker()
    const lastRunner = deskFor(() => before)
    const answered = await ask(BUY)
    await lastRunner.take(answered)
    lastRunner.answer(before as never, { id: answered, answer: BOUGHT })
    await lastRunner.flush()
    const id = await ask(BUY)
    await lastRunner.take(id)

    const after = worker()
    const restarted = deskFor(() => after)
    await restarted.start()
    await restarted.start()
    await restarted.take(id)
    expect(after.asks).toEqual([])
    expect(await outcomeOf(id)).toEqual({ end: "lost" })
    expect(await outcomeOf(answered), "what had ended keeps its outcome").toEqual({ end: "answered", answer: BOUGHT })
    expect((await audits()).map(row => row.meta)).toMatchObject([{ requestId: answered, outcome: "bought" }, { requestId: id, outcome: "unknown" }])
})

test("a restarted runner leaves a request nobody took alone, since nothing was sent for it", async () => {
    const id = await ask(BUY)
    await deskFor(worker).start()
    expect(await outcomeOf(id)).toBeNull()
})

test("an account with no worker ends the request as stopped and nothing is posted", async () => {
    const desk = deskFor(() => undefined)
    const id = await ask(BUY)
    await desk.take(id)
    await desk.flush()
    expect(await outcomeOf(id)).toEqual({ end: "stopped" })
    expect((await audits()).map(row => row.meta)).toMatchObject([{ requestId: id, outcome: "botStopped" }])
})

test("a worker that doesn't answer in time loses the request, and its late answer changes nothing", async () => {
    const bot = worker()
    const desk = deskFor(() => bot, { read: 5000, trade: 40 })
    const id = await ask(BUY)
    await desk.take(id)
    await expect.poll(() => outcomeOf(id)).toEqual({ end: "lost" })

    desk.answer(bot as never, { id, answer: BOUGHT })
    await desk.flush()
    expect(await outcomeOf(id)).toEqual({ end: "lost" })
    expect(await audits()).toHaveLength(1)
})

test("a worker that exits loses what it held, and a request for its account then ends as stopped", async () => {
    let running: FakeWorker | undefined = worker()
    const bot = running
    const desk = deskFor(() => running)
    const held = await ask(BUY)
    await desk.take(held)
    running = undefined
    desk.release(bot as never)
    await desk.flush()
    expect(await outcomeOf(held)).toEqual({ end: "lost" })

    const next = await ask(BUY)
    await desk.take(next)
    await desk.flush()
    expect(bot.asks).toHaveLength(1)
    expect(await outcomeOf(next)).toEqual({ end: "stopped" })
})

test("an answer from a worker that doesn't hold the request is dropped", async () => {
    const bot = worker()
    const desk = deskFor(() => bot)
    const id = await ask(BUY)
    await desk.take(id)
    desk.answer(worker() as never, { id, answer: BOUGHT })
    desk.answer(bot as never, { id, answer: { kind: "trade", result: { ok: "yes" } } })
    await desk.flush()
    expect(await outcomeOf(id)).toBeNull()
    desk.release(bot as never)
    await desk.flush()
})

test("a request older than the claim window is never sent, however late its wake-up comes", async () => {
    const bot = worker()
    const desk = deskFor(() => bot)
    const id = await ask(BUY)
    await db.update(storeRequests).set({ createdAt: sql`now() - interval '11 seconds'` }).where(eq(storeRequests.id, id))
    await desk.take(id)
    await desk.take("not-an-id")
    expect(bot.asks).toEqual([])
    expect(await outcomeOf(id)).toBeNull()
})

test("making a request wakes the runner's listener with the request's id", async () => {
    const listener = await db.$pool.connect()
    try {
        const woken: (string | undefined)[] = []
        listener.on("notification", ({ channel, payload }) => { if (channel === CHANNELS.store) woken.push(payload) })
        await listener.query(`listen ${CHANNELS.store}`)
        const id = await ask(READ)
        await expect.poll(() => woken).toContain(id)
    } finally {
        listener.release(true)
    }
})

test("the hourly prune drops requests older than a day and keeps the rest", async () => {
    const old = await ask(READ)
    const recent = await ask(READ)
    await db.update(storeRequests).set({ createdAt: sql`now() - interval '25 hours'` }).where(eq(storeRequests.id, old))
    await prunes(db).find(prune => prune.name === "store_requests")!.run()
    expect(await readStoreRequest(db, old)).toBeUndefined()
    expect(await readStoreRequest(db, recent)).toBeDefined()
})

async function onServer(serverId: number) {
    await db.insert(servers).values({ id: serverId, label: `Server ${serverId}`, wsHost: `s${serverId}.test`, zone: `EmpireEx_${serverId}` }).onConflictDoNothing()
    await db.update(gameAccounts).set({ serverId }).where(eq(gameAccounts.id, accountId))
}
const readOn = async (desk: StoreDesk, shop: StoreShop["id"]) => {
    const id = await ask({ kind: "read", shop })
    await desk.take(id)
    await desk.flush()
    return outcomeOf(id)
}
const sharedShop = (outcome: Awaited<ReturnType<typeof outcomeOf>>) => outcome?.end === "answered" && outcome.answer.kind === "read" ? outcome.answer.shop : undefined

test("a worker's shop list is kept for its server, and a stopped bot on that server reads the shop from it, read-only", async () => {
    await onServer(41)
    const endsAt = Date.now() + 3 * 86_400_000
    await db.insert(botStatus).values({ accountId, resources: { playerLevel: 70, legendLevel: 50, resources: { goldToken: 100_000, imperialDucat: 12 } } })
    const desk = deskFor(() => undefined)
    const before = Date.now()
    desk.listed(41, { eventId: 116, endsAt, entry: { PIDS: pidsOf(116) } })
    await desk.flush()

    const shop = sharedShop(await readOn(desk, "blacksmith"))
    expect(shop?.tabs.map(tab => [tab.id, tab.items.length]), "the tabs a level 70, legend 50 player sees").toEqual([
        ["sceatToken", 23], ["goldToken", 65], ["silverToken", 108], ["imperialDucat", 15], ["offeringShard", 1], ["xmasLTPEToken", 20], ["dragonriderLTPEToken", 20], ["rubies", 11],
    ])
    expect(shop?.tabs.every(tab => !tab.canBuy)).toBe(true)
    expect(shop?.tabs.find(tab => tab.id === "goldToken")).toMatchObject({ balance: 100_000 })
    expect(shop?.tabs.find(tab => tab.id === "imperialDucat")).toMatchObject({ balance: 12, cap: 2_000 })
    expect(shop).toMatchObject({ id: "blacksmith", endsAt })
    expect(shop?.shared?.seenAt).toBeGreaterThanOrEqual(before - 1000)
})

test("a stopped bot's read of a shop no bot on its server listed ends as stopped, since nothing says whether it is open", async () => {
    await onServer(42)
    const desk = deskFor(() => undefined)
    expect(await readOn(desk, "armourer")).toEqual({ end: "stopped" })

    desk.listed(43, { eventId: 27, endsAt: Date.now() + 86_400_000, entry: { PIDS: pidsOf(27) } })
    await desk.flush()
    expect(await readOn(desk, "armourer"), "another server's list").toEqual({ end: "stopped" })
})

test("a stopped bot's read of a shop whose listed event has ended answers closed", async () => {
    await onServer(42)
    const desk = deskFor(() => undefined)
    desk.listed(42, { eventId: 27, endsAt: Date.now() - 1000, entry: { PIDS: pidsOf(27) } })
    await desk.flush()
    expect(sharedShop(await readOn(desk, "armourer"))).toMatchObject({ id: "armourer", tabs: [], reason: "closed", shared: {} })
})

test("a list is kept only for a Store shop's event that ends within 60 days", async () => {
    await onServer(45)
    const desk = deskFor(() => undefined)
    desk.listed(45, { eventId: 4242, endsAt: Date.now() + 86_400_000, entry: { PIDS: [3021] } })
    desk.listed(45, { eventId: 27, endsAt: Date.now() + 61 * 86_400_000, entry: { PIDS: pidsOf(27) } })
    await desk.flush()
    expect(await db.select().from(serverShopEvents).where(eq(serverShopEvents.serverId, 45))).toEqual([])
})

test("with no worker a King's Market read, or any read before the game data is loaded, ends as stopped", async () => {
    expect(await readOn(deskFor(() => undefined), "kingsMarket")).toEqual({ end: "stopped" })
    expect(await readOn(deskFor(() => undefined, undefined, { shopData: () => undefined }), "blacksmith")).toEqual({ end: "stopped" })
})

test("a shop list that isn't one is dropped", async () => {
    await onServer(44)
    const desk = deskFor(() => undefined)
    desk.listed(44, { eventId: 116, endsAt: Date.now() + 86_400_000, entry: { PIDS: "3021" } })
    await desk.flush()
    expect(sharedShop(await readOn(desk, "blacksmith"))).toEqual({ id: "blacksmith", tabs: [], services: [], reason: "closed" })
})
