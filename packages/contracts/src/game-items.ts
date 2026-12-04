import * as z from "zod"
import { AttackTarget, ItemSource, type RowColumn } from "./plugins.ts"
import { LocaleCode } from "./schemas.ts"

/**
 * What a game item is to the plugins. A tool with a glory bonus is a banner, an offence support tool goes in `AST`,
 * and soldiers are troops.
 */
export const GameItemKind = z.enum(["banner", "tool", "supportTool", "troop"])
export type GameItemKind = z.infer<typeof GameItemKind>

export const COLUMN_KINDS: Record<Extract<RowColumn["type"], "tool" | "troop">, GameItemKind[]> = {
    tool: ["tool", "banner", "supportTool"],
    troop: ["troop"],
}

/**
 * Why a plugin can't get an item one way (packages/bot-core/orderable.js). `rubies`: it costs rubies. `rewardOnly`: it
 * has no price, so only events and rewards give it. `otherBuilding`: the barracks and workshops don't make it.
 * `unknownPrice`: it costs something the bot doesn't count. `notSold`: the armourer doesn't sell it for coins.
 */
export const ItemBlock = z.enum(["rubies", "rewardOnly", "otherBuilding", "unknownPrice", "notSold"])
export type ItemBlock = z.infer<typeof ItemBlock>

/** Why a plugin can't get the item, for each way it gets items; null where it can. */
export const ItemBlocks = z.object({ make: ItemBlock.nullable(), buy: ItemBlock.nullable() }) satisfies z.ZodType<Record<ItemSource, ItemBlock | null>>
export type ItemBlocks = z.infer<typeof ItemBlocks>

/** The bonus fields that can tell apart items sharing a name and level, in the order they are tried. */
export const GameItemBonus = z.enum([
    "ragePointBonus", "khanTabletBooster", "samuraiTokenBooster", "fameBonus", "wallBonus", "gateBonus", "defRangeBonus", "moatBonus",
    "meleeAttack", "rangeAttack", "meleeDefence", "rangeDefence",
])
export type GameItemBonus = z.infer<typeof GameItemBonus>

/**
 * What sets an item apart from others of the same kind, name and level. A Jade tool has a tier; a battleground tool is the
 * Maya copy of a workshop defence tool; a bonus is the one field that differs across the group.
 */
export const GameItemVariant = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("jade"), tier: z.number().int() }),
    z.object({ kind: z.literal("battleground") }),
    z.object({ kind: z.literal("bonus"), bonus: GameItemBonus, value: z.number() }),
])
export type GameItemVariant = z.infer<typeof GameItemVariant>

/**
 * One item from the game's items file, as the runner publishes it. `nameKey` is the game's own language-file key,
 * `name` its English text, and `names` its text in each app locale the game has a language file for.
 * `image` is the game CDN asset path, without the extension.
 */
export const PublishedGameItem = z.object({
    id: z.number().int(),
    kind: GameItemKind,
    nameKey: z.string(),
    name: z.string(),
    names: z.partialRecord(LocaleCode, z.string()),
    level: z.number().int().nullable(),
    /** The glory bonus in whole percent; null for none. */
    fameBonus: z.number().int().nullable(),
    blocked: ItemBlocks,
    image: z.string().nullable(),
    /** Where the item may attack, from the game's `allowedToAttack`; `-1` in a pair is any. Null when it may attack anywhere or the field couldn't be read. */
    attackTargets: z.array(AttackTarget).nullable(),
    /** Null when the item's kind, name and level are already unique. */
    variant: GameItemVariant.nullable(),
    /**
     * The highest version of the item, when a later one on its upgrade chain shares its kind, name and level. Pickers show
     * only that version, and saved settings name it in place of this item. Null when this item is the one shown.
     */
    supersededBy: z.number().int().nullable(),
})
export type PublishedGameItem = z.infer<typeof PublishedGameItem>

/** An item as a picker reads it: `localName` is its name in the locale asked for, or the English `name` when the game has none in it. */
export const GameItem = PublishedGameItem.omit({ names: true }).extend({ localName: z.string() })
export type GameItem = z.infer<typeof GameItem>

/** Whether an item whose `attackTargets` are given may attack one of a plugin's `targets`. Anything unrestricted, and any plugin that names no target, passes. */
export function allowedAtTargets(attackTargets: AttackTarget[] | null | undefined, targets: AttackTarget[] | undefined): boolean {
    if (!attackTargets?.length || !targets?.length)
        return true
    return targets.some(target => attackTargets.some(pair =>
        (pair.kingdom === ANY_TARGET || pair.kingdom === target.kingdom) && (pair.areaType === ANY_TARGET || pair.areaType === target.areaType)))
}

/** A pair's number for any kingdom or any area type. */
export const ANY_TARGET = -1
