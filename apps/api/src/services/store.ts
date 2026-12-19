import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import { sql } from "drizzle-orm"
import { StoreCurrency, type LocaleCode, type StoreNames, type StoreOutcome, type StoreShop, type StoreShopId, type StoreTrade, type StoreTradeAnswer } from "@gge/contracts"
import { auditStoreTrade, closeStoreRequest, openStoreRequest, readStoreRequest, storeNames, type Db, type StoreAuditOutcome } from "@gge/db"
import type { Ctx } from "../context.ts"
import { fail } from "../errors.ts"
import { getOwnedAccount } from "./accounts.ts"

/**
 * How long the API waits on a Store request. `takenMs` is for the runner to take it: past that the API ends the
 * request itself, so "nothing was sent" is certain. `answerMs` is for the bot's answer.
 */
export const STORE_WAIT = { takenMs: 5000, answerMs: 20_000, pollMs: 150 }
export type StoreWait = typeof STORE_WAIT

const botStopped = () => fail("CONFLICT", "BOT_STOPPED")
const tooMany = () => fail("TOO_MANY_REQUESTS", "RATE_LIMITED")

async function ownedBot({ db }: Ctx, userId: string, accountId: string) {
    const account = await getOwnedAccount(db, userId, accountId)
    return { running: account.status?.actualState === "running" }
}

async function outcomeOf({ db, storeWait: { takenMs, answerMs, pollMs } }: Ctx, id: string): Promise<StoreOutcome | undefined> {
    const started = Date.now()
    for (;;) {
        const request = await readStoreRequest(db, id)
        if (!request)
            return { end: "unheard" }
        if (request.outcome)
            return request.outcome
        const waited = Date.now() - started
        if (!request.sentAt && waited >= takenMs) {
            if (await closeStoreRequest(db, id, { end: "unheard" }, { unsentOnly: true }))
                return { end: "unheard" }
            continue
        }
        if (waited >= answerMs)
            return undefined
        await sleep(pollMs)
    }
}

const neverSent = (outcome: StoreOutcome | undefined) => outcome?.end === "stopped" || outcome?.end === "unheard"

/**
 * What shop `shop` sells now, read by the account's running bot. While the bot is not running, the runner answers
 * from the lists another bot on the same server saw (`shared`), and the API says the bot is stopped when it has none.
 */
export async function readStore(ctx: Ctx, userId: string, { accountId, shop }: { accountId: string; shop: StoreShopId }): Promise<StoreShop> {
    await getOwnedAccount(ctx.db, userId, accountId)
    if (!ctx.limits.storeRead.hit(accountId))
        throw tooMany()
    const id = randomUUID()
    await openStoreRequest(ctx.db, { id, userId, accountId, request: { kind: "read", shop } })
    const outcome = await outcomeOf(ctx, id)
    if (outcome?.end === "answered" && outcome.answer.kind === "read" && outcome.answer.shop)
        return outcome.answer.shop
    throw neverSent(outcome) ? botStopped() : fail("SERVICE_UNAVAILABLE", "STORE_SLOW")
}

/**
 * Buys or hires through the account's running bot, once per `requestId`. A `requestId` sent again joins the first
 * purchase and answers with its outcome. Every new attempt gets one audit row: here when it is refused before it is
 * queued, and from the step that ends its request otherwise.
 */
export async function tradeInStore(ctx: Ctx, userId: string, attempt: { accountId: string; requestId: string; trade: StoreTrade }): Promise<StoreTradeAnswer> {
    const { db, limits } = ctx
    const { accountId, requestId, trade } = attempt
    const { running } = await ownedBot(ctx, userId, accountId)
    const refuse = async (outcome: StoreAuditOutcome, error: Error) => {
        await auditStoreTrade(db, { userId, ...attempt }, { outcome })
        throw error
    }
    if (!await readStoreRequest(db, requestId)) {
        if (!running)
            await refuse("botStopped", botStopped())
        if (!limits.storeTrade.hit(accountId))
            await refuse("rateLimited", tooMany())
    }
    const opened = await openStoreRequest(db, { id: requestId, userId, accountId, request: trade })
    if (opened.as === "busy")
        await refuse("busy", fail("CONFLICT", "STORE_BUSY"))
    if (opened.as === "reused")
        throw fail("CONFLICT", "STORE_REQUEST_REUSED")
    const outcome = await outcomeOf(ctx, requestId)
    if (neverSent(outcome))
        throw botStopped()
    return outcome?.end === "answered" && outcome.answer.kind === "trade" ? { status: "done", result: outcome.answer.result } : { status: "unknown" }
}

/** The Store's currency and package names in `locale`, in English where the game has no text in it. */
export async function loadStoreNames(db: Pick<Db, "select">, locale: LocaleCode): Promise<StoreNames> {
    const rows = await db.select({ kind: storeNames.kind, key: storeNames.key, name: sql<string>`coalesce(${storeNames.names}->>${locale}, ${storeNames.name})` }).from(storeNames)
    return {
        currencies: rows.flatMap(({ kind, key, name }) => {
            const currency = StoreCurrency.safeParse(key)
            return kind === "currency" && currency.success ? [{ currency: currency.data, name }] : []
        }),
        packages: rows.filter(row => row.kind === "package").map(({ key, name }) => ({ pid: Number(key), name })),
    }
}
