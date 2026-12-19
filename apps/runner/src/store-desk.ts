import { createRequire } from "node:module"
import { ShopListed, StoreReply, StoreShop, storeBalancesIn, type ShopEntry, type StoreAsk, type StoreBalances, type StoreOutcome, type StoreShopId } from "@gge/contracts"
import { claimStoreRequest, closeAbandonedStoreRequests, closeStoreRequest, readSharedShopList, saveShopListed, type Db } from "@gge/db"
import type { ShopData } from "./shop-data.ts"

const require = createRequire(import.meta.url)
const { Store: ACTION } = require("@gge/bot-core/actions.json") as { Store: number }
const { SHOPS } = require("@gge/bot-core/shopTable.js") as { SHOPS: Record<StoreShopId, { event?: number }> }
const { sharedShop } = require("@gge/bot-core/storeShop.js") as {
    sharedShop: (id: StoreShopId, input: ShopData & {
        listed: { entry: ShopEntry; endsAt: number; seenAt: number } | undefined; now: number; level?: number; legendLevel?: number; balances: StoreBalances
    }) => unknown
}

type WorkerPort = { postMessage(message: unknown): void }

/** How long a worker may hold a request before it counts as lost. */
export const RELAY_MS = { read: 20_000, trade: 5 * 60_000 }

/** The events a worker's shop list is kept for: the Store's shops. */
const SHOP_EVENTS = new Set(Object.values(SHOPS).flatMap(shop => shop.event === undefined ? [] : [shop.event]))
/** The furthest end a kept list may have. A shop event runs days, so a later end is a bad message, not a list. */
const LONGEST_LIST_MS = 60 * 86_400_000

const levelOf = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type StoreDeskOptions = {
    db: Db
    workerOf(accountId: string): WorkerPort | undefined
    /** The game's data a read with no worker builds its shop from, or undefined until the runner has read it. */
    shopData(): ShopData | undefined
    relayMs?: typeof RELAY_MS
    logger?: Pick<Console, "warn">
}

/**
 * The runner's end of the Store's channel. It takes each request the API made (`store_requests`), relays it to the
 * account's worker and writes the worker's answer back. The claim in `take` is the only way a request reaches a
 * worker, and it succeeds once per request, so a doubled wake-up or a restart never sends a purchase twice.
 */
export class StoreDesk {
    private readonly options: StoreDeskOptions
    private readonly held = new Map<string, { worker: WorkerPort; timer: NodeJS.Timeout }>()
    private readonly writing = new Set<Promise<unknown>>()

    constructor(options: StoreDeskOptions) {
        this.options = options
    }

    /** Ends what the last runner's workers held. Call it once, under the runner lock, before listening for requests. */
    async start() {
        const lost = await closeAbandonedStoreRequests(this.options.db)
        if (lost)
            this.options.logger?.warn(`${lost} Store requests were out when the last runner stopped; their outcome is unknown`)
    }

    /**
     * Takes the request a wake-up names and posts it to its account's worker. With no worker, a read is answered from
     * the lists a bot on the account's server saw, and anything else ends as `stopped`.
     */
    async take(id: string) {
        if (!UUID.test(id))
            return
        await this.track((async () => {
            const claimed = await claimStoreRequest(this.options.db, id)
            if (!claimed)
                return
            const worker = this.options.workerOf(claimed.accountId)
            if (!worker) {
                await closeStoreRequest(this.options.db, id, claimed.request.kind === "read" ? await this.sharedRead(claimed.accountId, claimed.request.shop) : { end: "stopped" })
                return
            }
            const { relayMs = RELAY_MS } = this.options
            const timer = setTimeout(() => this.settle(id, { end: "lost" }), claimed.request.kind === "read" ? relayMs.read : relayMs.trade)
            this.held.set(id, { worker, timer })
            worker.postMessage([ACTION, { id, request: claimed.request } satisfies StoreAsk])
        })())
    }

    /** A worker's ShopListed message: its server's list of a shop event, kept for every account on `serverId`. */
    listed(serverId: number, payload: unknown) {
        const listed = ShopListed.safeParse(payload)
        if (!listed.success || !SHOP_EVENTS.has(listed.data.eventId) || listed.data.endsAt > Date.now() + LONGEST_LIST_MS)
            return this.options.logger?.warn("dropped an invalid shop list")
        void this.track(saveShopListed(this.options.db, serverId, listed.data))
    }

    /** A worker's Store message. An answer to a request that worker doesn't hold is dropped. */
    answer(worker: WorkerPort, payload: unknown) {
        const reply = StoreReply.safeParse(payload)
        if (!reply.success || this.held.get(reply.data.id)?.worker !== worker)
            return this.options.logger?.warn("dropped a Store reply nothing waits for")
        this.settle(reply.data.id, { end: "answered", answer: reply.data.answer })
    }

    /** The worker is gone: whatever it held can no longer be answered. */
    release(worker: WorkerPort) {
        for (const [id, holder] of this.held)
            if (holder.worker === worker)
                this.settle(id, { end: "lost" })
    }

    /** Waits for the writes in flight, for shutdown and tests. */
    async flush() {
        while (this.writing.size)
            await Promise.all(this.writing)
    }

    /**
     * Shop `shop` for an account with no worker, from its server's stored list, its levels and its balances in its
     * last report. `stopped` for a shop no event lists, or before the game data is read.
     */
    private async sharedRead(accountId: string, shop: StoreShopId): Promise<StoreOutcome> {
        const data = this.options.shopData()
        const event = SHOPS[shop]?.event
        const stored = data && event !== undefined ? await readSharedShopList(this.options.db, accountId, event) : undefined
        if (!data || !stored?.listed)
            return { end: "stopped" }
        const report = (stored.report ?? {}) as { playerLevel?: unknown; legendLevel?: unknown }
        const { listed } = stored
        const read = StoreShop.safeParse(sharedShop(shop, {
            ...data, now: Date.now(), level: levelOf(report.playerLevel), legendLevel: levelOf(report.legendLevel), balances: storeBalancesIn(stored.report),
            listed: listed && { entry: listed.entry, endsAt: listed.endsAt.getTime(), seenAt: listed.seenAt.getTime() },
        }))
        if (!read.success) {
            this.options.logger?.warn("a shared Store read is no StoreShop", read.error)
            return { end: "stopped" }
        }
        return { end: "answered", answer: { kind: "read", shop: read.data } }
    }

    private settle(id: string, outcome: StoreOutcome) {
        const holder = this.held.get(id)
        if (!holder)
            return
        clearTimeout(holder.timer)
        this.held.delete(id)
        void this.track(closeStoreRequest(this.options.db, id, outcome))
    }

    private track(work: Promise<unknown>) {
        const tracked = work.catch(error => this.options.logger?.warn("a Store request failed", error)).finally(() => this.writing.delete(tracked))
        this.writing.add(tracked)
        return tracked
    }
}
