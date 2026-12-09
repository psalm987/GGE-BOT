import * as z from "zod"
import { OverseerServiceId } from "./overseers.ts"

/** The in-game shops the Store shows. Each is a row of the bot's shop table (`packages/bot-core/shopTable.js`). */
export const StoreShopId = z.enum(["blacksmith", "armourer", "nomadKhan", "samurai", "kingsMarket"])
export type StoreShopId = z.infer<typeof StoreShopId>

const count = z.number().int().min(0)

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
 * One tab of a shop window: its own shop event, paid in one currency. `currency` is the bot's name for the balance
 * (a key of the worker's `resources`), null while the tab's currency is not known. `cap` is the most a player can hold.
 * `endsAt` (ms) is when the tab's event closes; a tab that is always open has none. `listing` says how much of the
 * tab `items` holds: all of it, only the packages seen in a live capture (`partial`), or none because the game gives
 * no list (`unknown`). A package that is not in `items` can't be bought.
 */
export const StoreTab = z.object({
    id: z.string().min(1).max(32),
    currency: z.string().min(1).max(64).nullable(),
    balance: count.optional(),
    cap: count.optional(),
    endsAt: z.number().int().optional(),
    listing: z.enum(["complete", "partial", "unknown"]),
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

/** A shop as the worker reads it now. Only the King's Market has `services`. */
export const StoreShop = z.object({
    id: StoreShopId,
    tabs: z.array(StoreTab),
    services: z.array(StoreService),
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
