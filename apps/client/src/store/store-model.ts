import {
    MODULES, type IconId, type StoreBalances, type StoreBlock, type StoreCurrency, type StoreItem, type StoreNames, type StoreRefusal, type StoreShop, type StoreShopId, type StoreTab,
    type StoreTradeAnswer,
} from "@gge/contracts"
import { moduleHref } from "../nav.ts"

type ItemShop = Exclude<StoreShopId, "kingsMarket">

export const SHOP_TABS: Readonly<Record<ItemShop, readonly string[]>> = {
    blacksmith: ["gold", "silver", "blacksmithTokens", "ducats", "rubies", "fireWyrm"],
    armourer: ["coins", "rubies"],
    nomadKhan: ["main"],
    samurai: ["main"],
}

const TAB_CURRENCY: Readonly<Record<string, StoreCurrency | undefined>> = {
    "armourer/coins": "coins", "armourer/rubies": "rubies", "blacksmith/gold": "goldToken", "blacksmith/silver": "silverToken",
    "blacksmith/ducats": "imperialDucat", "blacksmith/rubies": "rubies", "blacksmith/fireWyrm": "riftCoin", "samurai/main": "samuraiToken",
}

const CURRENCY_ICON: Readonly<Partial<Record<StoreCurrency, IconId>>> = {
    coins: "coins-pile", rubies: "gems", goldToken: "two-coins", silverToken: "horseshoe", imperialDucat: "crown-coin", riftCoin: "dragon-head", samuraiToken: "katana",
}
const UNKNOWN_CURRENCY_ICON: IconId = "anvil"

const isCurrency = (key: string | null | undefined): key is StoreCurrency => key !== null && key !== undefined && key in CURRENCY_ICON

export const currencyOf = (shop: StoreShopId, tab: string, read: StoreTab | undefined): StoreCurrency | undefined =>
    isCurrency(read?.currency) ? read.currency : TAB_CURRENCY[`${shop}/${tab}`]

export const iconOfCurrency = (currency: StoreCurrency | undefined): IconId => (currency ? CURRENCY_ICON[currency] : undefined) ?? UNKNOWN_CURRENCY_ICON

export const currencyName = (names: StoreNames | undefined, currency: StoreCurrency | undefined) =>
    currency ? names?.currencies.find(entry => entry.currency === currency)?.name : undefined

export const packageName = (names: StoreNames | undefined, pid: number) => names?.packages.find(entry => entry.pid === pid)?.name

export const balanceOf = (currency: StoreCurrency | undefined, balances: StoreBalances | undefined, read: StoreTab | undefined) =>
    (currency ? balances?.[currency] : undefined) ?? read?.balance

export type Unbuyable = StoreBlock | "stopped"
export const unbuyable = (tab: Pick<StoreTab, "canBuy" | "reason"> | undefined, running: boolean): Unbuyable | undefined =>
    !running ? "stopped" : tab && !tab.canBuy ? tab.reason ?? "unconfirmed" : undefined

export type CardState =
    | { kind: "ready" }
    | { kind: "tooExpensive"; short: number }
    | { kind: "soldOut" }
    | { kind: "blocked"; reason: Unbuyable }

export function cardState(item: StoreItem, balance: number | undefined, blocked: Unbuyable | undefined): CardState {
    if (item.left === 0) return { kind: "soldOut" }
    if (blocked) return { kind: "blocked", reason: blocked }
    if (balance !== undefined && balance < item.price) return { kind: "tooExpensive", short: item.price - balance }
    return { kind: "ready" }
}

const MOST_PACKS = 100_000

export function maxQuantity(item: StoreItem, balance: number | undefined): number {
    const stock = item.left ?? item.stock ?? Infinity
    const paid = balance === undefined ? 1 : Math.floor(balance / item.price)
    return Math.max(0, Math.min(item.maxPerClick ?? Infinity, stock, paid, MOST_PACKS))
}

export const clampQuantity = (quantity: number, max: number) => Math.min(Math.max(1, Math.floor(quantity) || 1), Math.max(1, max))

export const matchesSearch = (name: string, search: string) => {
    const text = name.toLowerCase()
    return search.toLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word))
}

export type TradePhase =
    | { step: "idle" }
    | { step: "waiting" }
    | { step: "done"; balanceAfter?: number }
    | { step: "refused"; reason: Exclude<StoreRefusal, "noReply">; code?: string }
    | { step: "unknown" }
    | { step: "failed"; message: string }

export function phaseOf(answer: StoreTradeAnswer): TradePhase {
    if (answer.status === "unknown") return { step: "unknown" }
    const { result } = answer
    if (result.ok) return { step: "done", ...result.balanceAfter !== undefined && { balanceAfter: result.balanceAfter } }
    if (result.reason === "noReply") return { step: "unknown" }
    return { step: "refused", reason: result.reason, ...result.code && { code: result.code } }
}

export function tabsOfShop(shop: StoreShopId, read: StoreShop | undefined): string[] {
    if (shop === "kingsMarket") return []
    const known = SHOP_TABS[shop]
    const extra = read?.tabs.map(tab => tab.id).filter(id => !known.includes(id)) ?? []
    return [...known, ...extra]
}

const AUTOMATION: Readonly<Record<StoreShopId, { module: string; plugin?: string }>> = {
    blacksmith: { module: "shops", plugin: "eventShopBlacksmith" },
    armourer: { module: "shops", plugin: "buyTools" },
    nomadKhan: { module: "shops", plugin: "eventShopNomadKhan" },
    samurai: { module: "shops", plugin: "eventShopSamurai" },
    kingsMarket: { module: "overseers" },
}

export function automationHref(accountId: string, shop: StoreShopId) {
    const { module, plugin } = AUTOMATION[shop]
    return moduleHref(accountId, MODULES.find(candidate => candidate.id === module)!, plugin)
}
