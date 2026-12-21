import * as z from "zod"
import { OverseerServiceId } from "./overseers.ts"

/** The in-game shops the Store shows. Each is a row of the bot's shop table (`packages/bot-core/shopTable.js`). */
export const StoreShopId = z.enum(["blacksmith", "armourer", "nomadKhan", "samurai", "kingsMarket"])
export type StoreShopId = z.infer<typeof StoreShopId>

const count = z.number().int().min(0)

/**
 * A currency, by its key in the worker's `resources`: `coins`, `rubies`, or the game's name for it with its first letter
 * in lower case (`sceatToken`, `xmasLTPEToken`). A shop's tabs come and go with the game's events, so the list is open:
 * any key of that form is one.
 */
export const StoreCurrency = z.string().max(64).regex(/^[a-z0-9][A-Za-z0-9]*$/)
export type StoreCurrency = z.infer<typeof StoreCurrency>

/** What the account holds of each currency, from the worker's last report. A currency the game hasn't reported is left out. */
export const StoreBalances = z.record(StoreCurrency, z.number())
export type StoreBalances = z.infer<typeof StoreBalances>

const WorkerReport = z.object({ resources: z.record(z.string(), z.unknown()) })

/**
 * The balances in a worker's status report. Its `resources` holds only the game's currencies: coins and rubies from
 * `gcu`, and every other one under its `currencies` name from `sce`. So every finite number there is a balance, and
 * a currency the game hasn't reported yet is not a number.
 */
export function storeBalancesIn(report: unknown): StoreBalances {
    const { data } = WorkerReport.safeParse(report)
    return Object.fromEntries(Object.entries(data?.resources ?? {}).flatMap(([key, balance]) =>
        typeof balance === "number" && Number.isFinite(balance) && StoreCurrency.safeParse(key).success ? [[key, balance]] : []))
}

/**
 * One package a tab sells now. `amount` is what one pack holds, `price` what one pack costs in the tab's currency, and
 * `stock` the most packs the game sells a player, when the package has a limit, and `left` how many of those the
 * player may still buy, when the game says. `maxPerClick` is null when one purchase has no limit.
 */
export const StoreItem = z.object({
    pid: z.number().int().positive(),
    amount: z.number().int().positive(),
    price: z.number().int().positive(),
    stock: z.number().int().positive().optional(),
    left: count.optional(),
    maxPerClick: z.number().int().positive().nullable(),
    /** The troop or tool (its wodID) the package holds, when it holds one: what a refill counts. */
    unit: z.number().int().positive().optional(),
})
export type StoreItem = z.infer<typeof StoreItem>

/**
 * Why a tab or a service can't be bought from:
 * - `unconfirmed`: no live purchase has shown the game's request for it yet.
 * - `closed`: its event is not running.
 * - `priceUnknown`: the game gives no price for it.
 */
export const StoreBlock = z.enum(["unconfirmed", "closed", "priceUnknown"])
export type StoreBlock = z.infer<typeof StoreBlock>

/**
 * One tab of a shop window: what the shop sells now for one currency, as the game's window shows it to the player.
 * `id` is that currency. `cap` is the most of it a player can hold, when the window shows one. A package that is not
 * in `items` can't be bought.
 */
export const StoreTab = z.object({
    id: StoreCurrency,
    balance: count.optional(),
    cap: count.optional(),
    items: z.array(StoreItem),
    canBuy: z.boolean(),
    reason: StoreBlock.optional(),
})
export type StoreTab = z.infer<typeof StoreTab>

/**
 * One King's Market service, paid in rubies. `price` and `durationDays` are missing while the game's offer can't be
 * read, and `runningSeconds` while the service is not running or its state is not known.
 */
export const StoreService = z.object({
    service: OverseerServiceId,
    price: count.optional(),
    durationDays: z.number().positive().optional(),
    runningSeconds: count.optional(),
    canBuy: z.boolean(),
    reason: StoreBlock.optional(),
})
export type StoreService = z.infer<typeof StoreService>

/**
 * A shop as the worker reads it now. Its `tabs` are in the window's order, and there are none while the shop's event
 * is not running (`reason` `closed`). `endsAt` (ms) is when the event closes. Only the King's Market has `services`.
 * `shared` is set when the account's bot is not running and the lists are the ones another bot on the same server
 * last saw, at `seenAt` (ms). Then no tab can be bought from.
 */
export const StoreShop = z.object({
    id: StoreShopId,
    tabs: z.array(StoreTab),
    services: z.array(StoreService),
    endsAt: z.number().int().optional(),
    reason: StoreBlock.extract(["closed"]).optional(),
    shared: z.object({ seenAt: z.number().int() }).optional(),
})
export type StoreShop = z.infer<typeof StoreShop>

/**
 * Why a purchase was not made. The first rows are found before anything is sent:
 * - `unknown`: no such shop, tab or service.
 * - `unconfirmed`, `closed`, `priceUnknown`: as in StoreBlock.
 * - `notSold`: the package is not in the tab's `items` now.
 * - `badQuantity`: not a whole number of packs above 0.
 * - `priceMoved`: the price is not the one the player saw.
 * - `overPerClick`: more packs than one purchase allows.
 * - `stockShort`: more packs than the package's stock.
 * - `balanceUnknown`, `balanceShort`: the balance is not known, or is under the cost.
 * - `noCastle`: the account's main castle is not known yet.
 * The rest come after the request went out:
 * - `refused`: the game refused, and `code` is its error name.
 * - `failed`: the request could not be sent, and `code` says why.
 * - `noReply`: the game did not answer, so the purchase may or may not have gone through. Never retry it unread.
 */
export const StoreRefusal = z.enum([
    "unknown", "unconfirmed", "closed", "priceUnknown", "notSold", "badQuantity", "priceMoved", "overPerClick", "stockShort", "balanceUnknown", "balanceShort",
    "noCastle", "refused", "failed", "noReply",
])
export type StoreRefusal = z.infer<typeof StoreRefusal>

/** What a purchase ended in. `balanceAfter` is the tab's balance once the game answered, when the bot holds it. */
export const StoreBuyResult = z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), balanceAfter: count.optional() }),
    z.object({ ok: z.literal(false), reason: StoreRefusal, code: z.string().max(100).optional() }),
])
export type StoreBuyResult = z.infer<typeof StoreBuyResult>

const packs = z.number().int().positive()

/**
 * What a player asks one account's bot to do in the Store: read a shop, buy packs of a package on a tab at the price
 * they saw, or hire a King's Market service at the price they saw. The API, the `store_requests` row and the
 * worker's message all carry this one shape.
 */
export const StoreRequest = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("read"), shop: StoreShopId }),
    z.object({ kind: z.literal("buy"), shop: StoreShopId, tab: StoreTab.shape.id, pid: packs, quantity: packs.max(100_000), expectedPrice: packs }),
    z.object({ kind: z.literal("hire"), service: OverseerServiceId, expectedPrice: packs }),
])
export type StoreRequest = z.infer<typeof StoreRequest>
/** A request that spends. */
export type StoreTrade = Exclude<StoreRequest, { kind: "read" }>

/**
 * The part of a shop event's `sei` entry that `shopView.js` reads: the package ids the event lists. It is the same for
 * every account on a server.
 */
export const ShopEntry = z.object({ PIDS: z.array(z.number().int().positive()).max(5000) })
export type ShopEntry = z.infer<typeof ShopEntry>

/** What the worker answers a StoreRequest with. `shop` is null for a shop the bot's table lacks. */
export const StoreWorkerAnswer = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("read"), shop: StoreShop.nullable() }),
    z.object({ kind: z.literal("trade"), result: StoreBuyResult }),
])
export type StoreWorkerAnswer = z.infer<typeof StoreWorkerAnswer>

/**
 * How a `store_requests` row ended:
 * - `answered`: the worker answered.
 * - `lost`: the request reached the worker and no answer came back, because the bot stopped, the runner restarted or
 *   the wait ran out. A purchase may or may not have gone through.
 * - `stopped`: the runner found no bot for the account. Nothing was sent.
 * - `unheard`: the runner never took the request. Nothing was sent.
 */
export const StoreOutcome = z.discriminatedUnion("end", [
    z.object({ end: z.literal("answered"), answer: StoreWorkerAnswer }),
    z.object({ end: z.literal("lost") }),
    z.object({ end: z.literal("stopped") }),
    z.object({ end: z.literal("unheard") }),
])
export type StoreOutcome = z.infer<typeof StoreOutcome>

const [readRequest, buyRequest, hireRequest] = StoreRequest.options
const press = { accountId: z.uuid(), requestId: z.uuid() }
export const StoreReadInput = readRequest.omit({ kind: true }).extend({ accountId: z.uuid() })
export const StoreBuyInput = buyRequest.omit({ kind: true }).extend(press)
export const StoreHireInput = hireRequest.omit({ kind: true }).extend(press)

/**
 * What a buy or a hire ended in, as far as the API knows when it answers. `done` carries the bot's result. `unknown`
 * means the bot got the request and no answer came in time: the purchase may or may not have gone through, so the
 * player checks the balance. Nothing retries it, and the same `requestId` sent again reads its outcome.
 */
export const StoreTradeAnswer = z.discriminatedUnion("status", [
    z.object({ status: z.literal("done"), result: StoreBuyResult }),
    z.object({ status: z.literal("unknown") }),
])
export type StoreTradeAnswer = z.infer<typeof StoreTradeAnswer>
