import type { IconId, StoreCurrency, StoreShopId } from "@gge/contracts"

export const FRAMES = ["common", "rare", "epic", "legendary"] as const
export type Frame = (typeof FRAMES)[number]

type Tint = "amber" | "emerald" | "azure" | "crimson" | "dusk" | "muted"

type ItemKind = "tool" | "unit" | "currency" | "lootBox" | "building" | "decoration" | "equipment" | "gem"

export type ItemArt = { icon: IconId; tint: Tint; frame: Frame; by: "package" | "name" | "kind" | "fallback" }
type Look = { icon: IconId; tint: Tint }

export type ArtInput = { pid: number; name?: string; price: number; shop: StoreShopId; tab: string; currency: string | null }

const FALLBACK: Look = { icon: "shopping-cart", tint: "muted" }

const BY_PACKAGE: Readonly<Record<number, Look & { frame?: Frame }>> = {
    3021: { icon: "two-coins", tint: "amber", frame: "common" },
}

const BY_NAME: readonly (readonly [RegExp, Look])[] = [
    [/\b(ballistas?|catapults?|trebuchets?|siege)\b/, { icon: "ballista", tint: "crimson" }],
    [/\b(banners?|flags?|standards?)\b/, { icon: "flying-flag", tint: "crimson" }],
    [/\bsundials?\b/, { icon: "sundial", tint: "amber" }],
    [/\bbells?\b/, { icon: "ringing-bell", tint: "amber" }],
    [/\boffer(ing|ings)\b/, { icon: "present", tint: "dusk" }],
    [/\bsilver\b/, { icon: "horseshoe", tint: "muted" }],
    [/\bducats?\b/, { icon: "crown-coin", tint: "amber" }],
    [/\btokens?\b/, { icon: "token", tint: "amber" }],
    [/\b(gold|coins?)\b/, { icon: "two-coins", tint: "amber" }],
    [/\b(chests?|crates?|boxes|box|bundles?|packs?|loot)\b/, { icon: "locked-chest", tint: "dusk" }],
    [/\bbarrels?\b/, { icon: "barrel", tint: "amber" }],
    [/\bladders?\b/, { icon: "ladder", tint: "amber" }],
    [/\b(flasks?|potions?|elixirs?)\b/, { icon: "round-bottom-flask", tint: "emerald" }],
    [/\b(guns?|muskets?|cannons?|rifles?)\b/, { icon: "musket", tint: "crimson" }],
    [/\bvip\b/, { icon: "crown", tint: "amber" }],
    [/\btickets?\b/, { icon: "ticket", tint: "dusk" }],
    [/\b(wyrms?|dragons?)\b/, { icon: "dragon-head", tint: "crimson" }],
    [/\b(samurai|katanas?)\b/, { icon: "katana", tint: "crimson" }],
    [/\b(diamonds?|jewels?)\b/, { icon: "cut-diamond", tint: "crimson" }],
    [/\b(rubies|ruby|gems?)\b/, { icon: "gems", tint: "crimson" }],
    [/\b(tools?|hammers?|rams?)\b/, { icon: "hammer-nails", tint: "amber" }],
    [/\b(armou?rs?|helmets?|shields?|swords?|weapons?|equipment)\b/, { icon: "mail-shirt", tint: "azure" }],
    [/\b(soldiers?|archers?|knights?|troops?|units?)\b/, { icon: "swordman", tint: "crimson" }],
    [/\b(towers?|castles?|keeps?|buildings?|gates?|walls?)\b/, { icon: "stone-tower", tint: "azure" }],
    [/\b(decorations?|fountains?|statues?|gardens?)\b/, { icon: "fountain", tint: "emerald" }],
]

const BY_KIND: Readonly<Record<ItemKind, Look>> = {
    tool: { icon: "hammer-nails", tint: "amber" },
    unit: { icon: "swordman", tint: "crimson" },
    currency: { icon: "two-coins", tint: "amber" },
    lootBox: { icon: "locked-chest", tint: "dusk" },
    building: { icon: "stone-tower", tint: "azure" },
    decoration: { icon: "fountain", tint: "emerald" },
    equipment: { icon: "mail-shirt", tint: "azure" },
    gem: { icon: "gems", tint: "crimson" },
}

const KIND_OF_TAB: Readonly<Record<string, ItemKind>> = {
    "armourer/coins": "tool",
    "armourer/rubies": "tool",
    "blacksmith/gold": "currency",
    "blacksmith/silver": "currency",
    "blacksmith/blacksmithTokens": "lootBox",
    "blacksmith/ducats": "lootBox",
    "blacksmith/rubies": "lootBox",
    "blacksmith/fireWyrm": "lootBox",
    "nomadKhan/main": "lootBox",
    "samurai/main": "lootBox",
}

const WEIGHT: Readonly<Record<StoreCurrency, number>> = {
    coins: 1, rubies: 120, goldToken: 40, silverToken: 10, imperialDucat: 150, riftCoin: 60, samuraiToken: 30,
}
const TIERS: readonly [number, Frame][] = [[2_000, "common"], [20_000, "rare"], [200_000, "epic"]]
const BUMPED: ReadonlySet<ItemKind> = new Set(["lootBox", "gem", "equipment"])

const weightOf = (currency: string | null) => (currency && currency in WEIGHT ? WEIGHT[currency as StoreCurrency] : 1)

export function frameOf(price: number, currency: string | null, kind: ItemKind | undefined): Frame {
    const value = price * weightOf(currency)
    const tier = TIERS.findIndex(([below]) => value < below)
    const index = tier === -1 ? FRAMES.length - 1 : tier
    return FRAMES[Math.min(FRAMES.length - 1, index + (kind && BUMPED.has(kind) ? 1 : 0))]!
}

export function itemArt({ pid, name, price, shop, tab, currency }: ArtInput): ItemArt {
    const kind = KIND_OF_TAB[`${shop}/${tab}`]
    const frame = (look: { frame?: Frame }) => look.frame ?? frameOf(price, currency, kind)
    const own = BY_PACKAGE[pid]
    if (own) return { icon: own.icon, tint: own.tint, frame: frame(own), by: "package" }
    const text = name?.toLowerCase()
    const word = text ? BY_NAME.find(([pattern]) => pattern.test(text)) : undefined
    if (word) return { ...word[1], frame: frame({}), by: "name" }
    if (kind) return { ...BY_KIND[kind], frame: frame({}), by: "kind" }
    return { ...FALLBACK, frame: frame({}), by: "fallback" }
}
