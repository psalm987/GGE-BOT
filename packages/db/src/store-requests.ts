import { and, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm"
import { StoreOutcome, StoreRequest, type StoreRefusal, type StoreTrade } from "@gge/contracts"
import type { Db } from "./index.ts"
import { auditLog, storeRequests } from "./schema.ts"

/** A request is never sent to a worker later than this many seconds after it was made, so a late wake-up sends nothing. */
export const STORE_CLAIM_WITHIN_SECS = 10

export type StoredRequest = { id: string; userId: string; accountId: string; request: StoreRequest; sentAt: Date | null; outcome: StoreOutcome | null }

/**
 * How a buy or hire attempt ended, as its audit row says it: `bought`, the bot's own refusal, `unknown` when the
 * request reached the bot and no answer came back, or why it never reached the bot.
 */
export type StoreAuditOutcome = "bought" | StoreRefusal | "unknown" | "botStopped" | "rateLimited" | "busy"

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0]
type Attempt = { userId: string; accountId: string; requestId: string; trade: StoreTrade }

const storedOf = (row: typeof storeRequests.$inferSelect): StoredRequest => ({
    id: row.id, userId: row.userId, accountId: row.accountId, sentAt: row.sentAt,
    request: StoreRequest.parse(row.request),
    outcome: row.outcome === null ? null : StoreOutcome.parse(row.outcome),
})

function auditOutcomeOf(outcome: StoreOutcome): { outcome: StoreAuditOutcome; code?: string } {
    if (outcome.end === "lost")
        return { outcome: "unknown" }
    if (outcome.end !== "answered" || outcome.answer.kind !== "trade")
        return { outcome: "botStopped" }
    const { result } = outcome.answer
    return result.ok ? { outcome: "bought" } : { outcome: result.reason, ...(result.code !== undefined && { code: result.code }) }
}

/**
 * The audit row of one buy or hire attempt: who, which account, what was asked and how it ended. The API calls it
 * for an attempt it refuses before a row exists. Every other attempt is audited by the step that closes its row.
 */
export async function auditStoreTrade(db: Pick<Db, "insert">, { userId, accountId, requestId, trade: { kind, ...asked } }: Attempt, ended: { outcome: StoreAuditOutcome; code?: string }) {
    await db.insert(auditLog).values({ actorId: userId, action: `store.${kind}`, targetType: "account", targetId: accountId, meta: { requestId, ...asked, ...ended } })
}

async function close(tx: Tx, where: SQL | undefined, outcome: StoreOutcome) {
    const closed = await tx.update(storeRequests).set({ closedAt: sql`now()`, outcome }).where(and(isNull(storeRequests.outcome), where)).returning()
    for (const row of closed.map(storedOf))
        if (row.request.kind !== "read")
            await auditStoreTrade(tx, { userId: row.userId, accountId: row.accountId, requestId: row.id, trade: row.request }, auditOutcomeOf(outcome))
    return closed.length
}

const pastClaim = sql`${storeRequests.createdAt} <= now() - make_interval(secs => ${STORE_CLAIM_WITHIN_SECS})`

/**
 * Opens a request, whose insert wakes the runner, or finds the one `id` already opened:
 * - `opened`: the row is new.
 * - `replayed`: `id` exists for the same player, account and request. Nothing was added.
 * - `reused`: `id` exists for something else.
 * - `busy`: the account has another buy or hire open.
 * It first ends the account's rows that the runner can no longer claim, so a request the API lost track of never
 * holds the account's one purchase.
 */
export async function openStoreRequest(db: Db, asked: Pick<StoredRequest, "id" | "userId" | "accountId" | "request">): Promise<{ as: "opened" | "replayed"; request: StoredRequest } | { as: "reused" | "busy" }> {
    return db.transaction(async tx => {
        await close(tx, and(eq(storeRequests.accountId, asked.accountId), isNull(storeRequests.sentAt), pastClaim), { end: "unheard" })
        const [opened] = await tx.insert(storeRequests).values(asked).onConflictDoNothing().returning()
        if (opened)
            return { as: "opened" as const, request: storedOf(opened) }
        const [existing] = await tx.select().from(storeRequests).where(eq(storeRequests.id, asked.id))
        if (!existing)
            return { as: "busy" as const }
        const request = storedOf(existing)
        const same = request.userId === asked.userId && request.accountId === asked.accountId
            && JSON.stringify(request.request) === JSON.stringify(StoreRequest.parse(asked.request))
        return same ? { as: "replayed" as const, request } : { as: "reused" as const }
    })
}

export async function readStoreRequest(db: Pick<Db, "select">, id: string): Promise<StoredRequest | undefined> {
    const [row] = await db.select().from(storeRequests).where(eq(storeRequests.id, id))
    return row && storedOf(row)
}

/**
 * The runner's claim, the one gate to a worker: marks request `id` sent and returns it, only if nobody claimed or
 * closed it and it is younger than STORE_CLAIM_WITHIN_SECS. Undefined otherwise, and then nothing may be sent.
 */
export async function claimStoreRequest(db: Pick<Db, "update">, id: string): Promise<StoredRequest | undefined> {
    const [claimed] = await db.update(storeRequests).set({ sentAt: sql`now()` })
        .where(and(eq(storeRequests.id, id), isNull(storeRequests.sentAt), isNull(storeRequests.outcome), sql`not ${pastClaim}`)).returning()
    return claimed && storedOf(claimed)
}

/**
 * Ends request `id` with `outcome` and audits it, if it is still open. With `unsentOnly` it also has to be
 * unclaimed, which is how the API ends a request the runner never took. False when someone else ended or claimed
 * it first.
 */
export async function closeStoreRequest(db: Db, id: string, outcome: StoreOutcome, { unsentOnly = false } = {}): Promise<boolean> {
    return db.transaction(async tx => await close(tx, and(eq(storeRequests.id, id), unsentOnly ? isNull(storeRequests.sentAt) : undefined), outcome) > 0)
}

/**
 * For a starting runner: every claimed, open request was with a worker of a runner that is gone, so each ends as
 * `lost`. Returns how many.
 */
export const closeAbandonedStoreRequests = (db: Db): Promise<number> =>
    db.transaction(tx => close(tx, isNotNull(storeRequests.sentAt), { end: "lost" }))
