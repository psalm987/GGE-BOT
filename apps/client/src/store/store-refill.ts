import { CastleRef, MAIN_CASTLE, STORE_PLUGINS, type PluginCatalogEntry, type PluginSettings, type RowValue, type StoreShopId } from "@gge/contracts"
import { optionValues, optionsToSave, type OptionValues } from "../plugin-values.ts"

/**
 * One Store item's automatic buying, as its shop's plugin stores it:
 * - an event shop package: `most` packages in each pass of the shop's rule (a `shopPackages` row), and a refill of
 *   `packs` packages whenever the main castle holds fewer than `below` of what it contains (a `shopRefills` row).
 * - an armourer package: the stock of the tool it holds to keep in each castle (the `targets` rows of that tool).
 */
export type EventShopRule = { kind: "eventShop"; most?: number; refill?: { below: number; packs: number } }
export type Keep = { castle: CastleRef; stock: number }
export type ArmourerRule = { kind: "armourer"; tool: number; keeps: Keep[] }
export type ItemRule = EventShopRule | ArmourerRule

export type StoreShopWithPlugin = keyof typeof STORE_PLUGINS
export const storePluginOf = (shop: StoreShopId): string | undefined => STORE_PLUGINS[shop as StoreShopWithPlugin]

/** Each shop's option that, while on, writes purchases to the log instead of sending them, refills included. */
const LOG_ONLY: Readonly<Record<StoreShopWithPlugin, string>> = { blacksmith: "shopLogOnly", armourer: "dryRunOrders", nomadKhan: "shopLogOnly", samurai: "shopLogOnly" }
export const logOnlyKey = (shop: StoreShopId): string | undefined => LOG_ONLY[shop as StoreShopWithPlugin]
/** Whether the shop only logs what it would buy, by its values on screen, which hold the option's default when it was never saved. */
export const logsOnly = (shop: StoreShopId, options: OptionValues) => { const key = logOnlyKey(shop); return key !== undefined && options[key] === true }

/** New refill and keep rows start where PALACE starts them: a refill below 100 of 1 package, a stock of 1,000. */
export const NEW_REFILL = { below: 100, packs: 1 } as const
export const NEW_KEEP_STOCK = 1000

const rowsOf = (options: OptionValues, key: string): RowValue[] => Array.isArray(options[key]) ? (options[key] as RowValue[]).filter(row => row && typeof row === "object") : []
const numberOf = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined

/** The item's rule in `options`, the plugin's values on screen. An armourer package that holds no tool has none. */
export function ruleOf(shop: StoreShopId, options: OptionValues, pid: number, unit: number | undefined): ItemRule | undefined {
    if (shop === "armourer") {
        if (unit === undefined) return undefined
        const keeps = rowsOf(options, "targets").flatMap(row => {
            const castle = CastleRef.safeParse(row.castle)
            return numberOf(row.tool) === unit && castle.success ? [{ castle: castle.data, stock: numberOf(row.stock) ?? 0 }] : []
        })
        return { kind: "armourer", tool: unit, keeps }
    }
    if (!storePluginOf(shop)) return undefined
    const listed = rowsOf(options, "shopPackages").find(row => numberOf(row.shopPackage) === pid)
    const refill = rowsOf(options, "shopRefills").find(row => numberOf(row.shopPackage) === pid)
    return {
        kind: "eventShop",
        ...listed && { most: numberOf(listed.shopMost) ?? 1 },
        ...refill && { refill: { below: numberOf(refill.shopBelow) ?? NEW_REFILL.below, packs: numberOf(refill.shopPacks) ?? NEW_REFILL.packs } },
    }
}

/**
 * `rows` with the rows `mine` picks replaced by `next`, which take the place of the first of them, or go last when
 * there were none: the order of a list decides what the bot buys first.
 */
function replaceRows(rows: RowValue[], mine: (row: RowValue) => boolean, next: RowValue[]): RowValue[] {
    const at = rows.findIndex(mine)
    const kept = rows.filter(row => !mine(row))
    const index = at < 0 ? kept.length : at
    return [...kept.slice(0, index), ...next, ...kept.slice(index)]
}

/** `options` with the item's rule set to `rule`. */
export function withRule(options: OptionValues, pid: number, rule: ItemRule): OptionValues {
    if (rule.kind === "armourer") {
        const rows = replaceRows(rowsOf(options, "targets"), row => numberOf(row.tool) === rule.tool,
            rule.keeps.map(keep => ({ castle: keep.castle, tool: rule.tool, stock: keep.stock })))
        return { ...options, targets: rows }
    }
    const isMine = (row: RowValue) => numberOf(row.shopPackage) === pid
    return {
        ...options,
        shopPackages: replaceRows(rowsOf(options, "shopPackages"), isMine, rule.most === undefined ? [] : [{ shopPackage: pid, shopMost: rule.most }]),
        shopRefills: replaceRows(rowsOf(options, "shopRefills"), isMine, rule.refill ? [{ shopPackage: pid, shopBelow: rule.refill.below, shopPacks: rule.refill.packs }] : []),
    }
}

export const hasRule = (rule: ItemRule | undefined) =>
    rule !== undefined && (rule.kind === "armourer" ? rule.keeps.length > 0 : rule.most !== undefined || rule.refill !== undefined)

/** A new keep row: the kingdom's main castle when no row names it yet, else the first castle not named yet. */
export function newKeep(keeps: Keep[], castles: readonly CastleRef[]): Keep {
    const named = (castle: CastleRef) => keeps.some(keep => keep.castle.kingdom === castle.kingdom && keep.castle.id === castle.id)
    const main = { kingdom: 0, id: MAIN_CASTLE }
    return { castle: !named(main) ? main : castles.find(castle => !named(castle)) ?? main, stock: NEW_KEEP_STOCK }
}

/**
 * What the account saves when one item's rule changes: every other setting as saved, and the shop's plugin with its new
 * options, and `also` the other options the player changed with it. Setting a rule turns the plugin on, since a rule is asked for to be bought; clearing one leaves the switch.
 */
export function settingsWithRule(saved: PluginSettings, entry: PluginCatalogEntry, pid: number, rule: ItemRule, also: OptionValues = {}): PluginSettings {
    const current = saved[entry.key]
    const options = { ...withRule(optionValues(entry, current?.options), pid, rule), ...also }
    return { ...saved, [entry.key]: { enabled: Boolean(current?.enabled) || hasRule(rule), options: optionsToSave(entry, options) } }
}

/** What an item's card says of its rule: client keys and their values, none for an item with no rule. */
export function badgesOf(rule: ItemRule | undefined): { key: string; values: Record<string, number> }[] {
    if (!rule) return []
    if (rule.kind === "armourer")
        return rule.keeps.length === 0 ? [] : rule.keeps.length === 1
            ? [{ key: "store.auto.badge.keep", values: { stock: rule.keeps[0]!.stock } }]
            : [{ key: "store.auto.badge.keepCastles", values: { castles: rule.keeps.length } }]
    return [
        ...rule.refill ? [{ key: "store.auto.badge.refill", values: { below: rule.refill.below } }] : [],
        ...rule.most !== undefined ? [{ key: "store.auto.badge.each", values: { most: rule.most } }] : [],
    ]
}
