import { createRequire } from "node:module"
import { StoreReply, type StoreAsk, type StoreOutcome } from "@gge/contracts"
import { claimStoreRequest, closeAbandonedStoreRequests, closeStoreRequest, type Db } from "@gge/db"

const require = createRequire(import.meta.url)
const { Store: ACTION } = require("@gge/bot-core/actions.json") as { Store: number }

type WorkerPort = { postMessage(message: unknown): void }

/** How long a worker may hold a request before it counts as lost. */
export const RELAY_MS = { read: 20_000, trade: 5 * 60_000 }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export type StoreDeskOptions = {
    db: Db
    workerOf(accountId: string): WorkerPort | undefined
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

    /** Takes the request a wake-up names and posts it to its account's worker. A request with no worker ends as `stopped`. */
    async take(id: string) {
        if (!UUID.test(id))
            return
        await this.track((async () => {
            const claimed = await claimStoreRequest(this.options.db, id)
            if (!claimed)
                return
            const worker = this.options.workerOf(claimed.accountId)
            if (!worker) {
                await closeStoreRequest(this.options.db, id, { end: "stopped" })
                return
            }
            const { relayMs = RELAY_MS } = this.options
            const timer = setTimeout(() => this.settle(id, { end: "lost" }), claimed.request.kind === "read" ? relayMs.read : relayMs.trade)
            this.held.set(id, { worker, timer })
            worker.postMessage([ACTION, { id, request: claimed.request } satisfies StoreAsk])
        })())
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
