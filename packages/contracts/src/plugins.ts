import * as z from "zod"
import { PluginBlock } from "./plugin-blocks.ts"
import { ArmyMode, AutofillSource, SkipTypes, WavePlan } from "./army.ts"
import { MAX_COMMANDERS, PluginCheckDef } from "./plugin-checks.ts"

const key = z.string().min(1)
/** Shows the option only while the plugin's ArmyMode option is in this mode. */
const army = ArmyMode.optional()
/** Holds while the Select option it names is on one of the listed choices. */
const condition = z.object({ key, in: z.array(z.number().int()).min(1) })
/** Shows the option only while the condition holds. */
const showWhen = condition.optional()
/** Draws the option in its own card under the module's Status card, titled by the plugin's `<plugin>.<card>.title` text, instead of among the plugin's other options. */
const card = key.optional()

/** One of the player's castles, as a bot reports it: the castle's object id within its kingdom. */
export const CastleRef = z.object({ kingdom: z.number().int().min(0), id: z.number().int() })
export type CastleRef = z.infer<typeof CastleRef>
/** A castle ref with this id stands for the kingdom's main castle, whichever castle that is. Old kingdom rows read as it. */
export const MAIN_CASTLE = -1
/** The game's area types of a kingdom's main castle: the main castle, an external kingdom's castle and Berimond's. */
export const MAIN_CASTLE_AREA_TYPES: readonly number[] = [1, 12, 15]

/** The game items an OrderedList picks from. */
export const ItemCatalog = z.enum(["banners", "tools", "troops", "supportTools"])
export type ItemCatalog = z.infer<typeof ItemCatalog>

/** What a Number option counts, shown after its value. */
export const NumberUnit = z.enum(["seconds", "minutes", "hours", "percent", "attacks", "troops", "rubies", "coins", "clicks", "tools"])
export type NumberUnit = z.infer<typeof NumberUnit>

/** The game's kingdoms by id: Great Empire, Burning Sands, Everwinter Glacier, Fire Peaks, Storm Islands and Berimond. */
export const KINGDOM_IDS = [0, 1, 2, 3, 4, 10] as const

const Stored = z.union([z.string(), z.number(), z.boolean()])
/**
 * What a Select means for a record stored before it existed. `from` holds the options it replaced, each with the
 * default it had. The first case whose values all match the stored ones gives the choice, else `otherwise`. A Select
 * that took over an older option's own key names that key in `from`. Such a Select reads its choice again while an
 * option it replaced under another key is stored beside it, so its own stored value is one more input to the cases.
 * Stored records are read through this and never rewritten; packages/bot-core/legacyOptions.js reads the same shape
 * for the bot.
 */
export const LegacyChoice = z.object({
    from: z.record(key, Stored),
    cases: z.array(z.tuple([z.record(key, Stored), z.number().int().min(0)])),
    otherwise: z.number().int().min(0),
})
export type LegacyChoice = z.infer<typeof LegacyChoice>

/** How a plugin gets a game item: made in the barracks or the workshops, or bought from the armourer. */
export const ItemSource = z.enum(["make", "buy"])
export type ItemSource = z.infer<typeof ItemSource>

/** A column of a Rows option: a castle, a kingdom, a game item, a bounded number, a tick box, or one of a few choices. */
export const RowColumn = z.discriminatedUnion("type", [
    /** `legacyKingdom` names the kingdom column this one replaced: a stored row that has only that reads as the kingdom's main castle. */
    z.object({ key, type: z.literal("castle"), legacyKingdom: key.optional() }),
    /** `exclude` lists kingdoms the plugin can't use, which the editor doesn't offer and saving refuses. */
    z.object({ key, type: z.literal("kingdom"), exclude: z.array(z.number().int()).optional() }),
    /** `source` is how the plugin gets the item, so the picker greys out what it can't get that way, with `GameItem.blocked`'s reason. */
    z.object({ key, type: z.literal("tool"), source: ItemSource.optional() }),
    z.object({ key, type: z.literal("troop"), source: ItemSource.optional() }),
    z.object({ key, type: z.literal("number"), min: z.number(), max: z.number(), default: z.number().optional() }),
    /** A tick box, off in a row that doesn't hold it. Ticked, it stands in for the number column `insteadOf`, which the row may then leave out. */
    z.object({ key, type: z.literal("checkbox"), insteadOf: key.optional() }),
    /** Keeps the index of the picked choice, like a Select option. Each choice is a bot-locale key, or a plain number shown as it is. A new row starts on the first. */
    z.object({ key, type: z.literal("choice"), selection: z.array(z.string()).min(1) }),
])
export type RowColumn = z.infer<typeof RowColumn>

/** One row of a Rows option, by column key: a castle, a kingdom id, an item's wodID, a number, a tick, or a choice's index. */
export const RowValue = z.record(z.string(), z.union([z.number(), z.boolean(), CastleRef]))
export type RowValue = z.infer<typeof RowValue>

/** Whether a row may leave `column` empty: a tick box, and a number that a ticked box of the row stands in for. */
export const mayBeEmpty = (columns: readonly RowColumn[], column: RowColumn, row: RowValue) =>
    column.type === "checkbox" || columns.some(other => other.type === "checkbox" && other.insteadOf === column.key && row[other.key] === true)

/**
 * A shared bucket of the commander map: every member plugin may send the bucket's commanders. `first` members are
 * served first when several members wait for the same commander.
 */
export const CommanderBucket = z.object({ key, members: z.array(key).min(1), first: z.array(key).optional() })
export type CommanderBucket = z.infer<typeof CommanderBucket>

/**
 * An account's commander map: the owner of each commander by number, so the first entry owns commander 1. An owner is
 * a plugin's key or a bucket's key, and "" owns nothing. A list with no owner in it is no map: every plugin then
 * keeps its own commander list. bot-core's commanderMap.js reads the same shape.
 */
export const CommanderMap = z.array(z.string().max(64)).max(MAX_COMMANDERS)
export type CommanderMap = z.infer<typeof CommanderMap>

/** A troop or tool of a Blade Coast setup, as its unit type and level: "<type>#<level>". */
export const UnitChoice = z.string().max(80).regex(/^[A-Za-z][A-Za-z0-9_]*#\d+$/)
export type UnitChoice = z.infer<typeof UnitChoice>

/** What an attack tool lowers on the defender: its wall, its gate or its ranged defence. */
export const ToolRole = z.enum(["wall", "gate", "ranged"])
export type ToolRole = z.infer<typeof ToolRole>
export const TOOL_ROLES = ToolRole.options

/** Where a player recruits a unit, as bot-core's unitCatalog.js sorts them. */
export const RecruitGroup = z.enum(["attackTroops", "defenceTroops", "eventTroops", "attackTools", "defenceTools"])
export type RecruitGroup = z.infer<typeof RecruitGroup>

/**
 * A troop the Blade Coast camp takes, with each of its levels. `nameKey` is the game's language-file key, rendered
 * through the `game` namespace, and `name` its English text.
 */
export const BladeCoastUnit = z.object({
    type: z.string().min(1).max(64), nameKey: z.string(), name: z.string(), recruitGroup: RecruitGroup, levels: z.array(z.number().int().min(0)).min(1),
})
export type BladeCoastUnit = z.infer<typeof BladeCoastUnit>
/** A tool the Blade Coast islands accept, with the defences it lowers. */
export const BladeCoastTool = BladeCoastUnit.extend({ roles: z.array(ToolRole).min(1) })
export type BladeCoastTool = z.infer<typeof BladeCoastTool>

/** Kingdoms a Blade Coast camp is never supplied from: Berimond. */
export const BLADE_COAST_EXCLUDED_KINGDOMS: readonly number[] = [10]

/**
 * What the Blade Coast plugin sends to its camp: troops of one type and level, and one tool for each defence, all from
 * one castle. Each part is null until the player picks it.
 */
export const BladeCoastSetup = z.object({
    castle: CastleRef.nullable(),
    troop: UnitChoice.nullable(),
    tools: z.object({ wall: UnitChoice.nullable(), gate: UnitChoice.nullable(), ranged: UnitChoice.nullable() }),
})
export type BladeCoastSetup = z.infer<typeof BladeCoastSetup>

/**
 * A kind of building a Build plan may name, as bot-core's buildPlan.js offers it. `nameKey` is the game's language-file
 * key, rendered through the `game` namespace, and `label` its English text. `maxCount` is 0 for no limit. An
 * `upgradeOnly` kind is one the castle is given, such as the keep, and `all` means every one the castle has, as with
 * towers. `kingdoms` and `areaTypes` are empty for anywhere. `requires` holds each level's required player level and
 * legend level, level 1 first.
 */
export const BuildingChoice = z.object({
    name: z.string().min(1).max(64), nameKey: z.string(), label: z.string(),
    category: z.enum(["CASTLE", "CIVIL", "MILITARY", "DECO"]),
    maxLevel: z.number().int().min(1), maxCount: z.number().int().min(0),
    upgradeOnly: z.boolean(), all: z.boolean(),
    kingdoms: z.array(z.number().int()), notKingdoms: z.array(z.number().int()), areaTypes: z.array(z.number().int()),
    requires: z.array(z.tuple([z.number().int(), z.number().int()])),
})
export type BuildingChoice = z.infer<typeof BuildingChoice>

/** One row of a Build plan: the castle should have `count` of `building` at `level` or higher. */
export const BuildPlanRow = z.strictObject({ building: z.string().min(1).max(64), level: z.number().int().min(1), count: z.number().int().min(1) })
export type BuildPlanRow = z.infer<typeof BuildPlanRow>
/** A castle's part of a Build plan: its rows, whether builds are finished with time skips, whether expansions are bought with wood and stone, and whether the Berimond camp's marketplace is taken down. */
export const BuildPlanCastle = z.strictObject({ castle: CastleRef, useSkips: z.boolean(), buyExpansions: z.boolean(), demolishMarket: z.boolean().optional(), rows: z.array(BuildPlanRow) })
export type BuildPlanCastle = z.infer<typeof BuildPlanCastle>
/** What the Build plugin builds: a part for each castle, each castle once. */
export const BuildPlan = z.array(BuildPlanCastle)
export type BuildPlan = z.infer<typeof BuildPlan>

export const BUILD_PLAN_MAX_CASTLES = 50
export const BUILD_PLAN_MAX_ROWS = 80
/** The most a row may ask for of a building the game sets no limit on. */
export const BUILD_PLAN_MAX_COUNT = 100
/** Berimond's kingdom id. Its camp takes only buildings that name it. */
export const BERIMOND_KINGDOM = 10

/** Whether a castle of `kingdom` may have the building: bot-core's buildPlan.js applies the same rule before it builds. */
export const buildingFitsKingdom = (choice: BuildingChoice, kingdom: number) =>
    !choice.notKingdoms.includes(kingdom) && (choice.kingdoms.length ? choice.kingdoms.includes(kingdom) : kingdom !== BERIMOND_KINGDOM)

/** The most a row may ask for of the building: 1 of an upgrade-only kind, else the game's limit, else BUILD_PLAN_MAX_COUNT. */
export const buildingCountLimit = (choice: BuildingChoice) => choice.upgradeOnly ? 1 : choice.maxCount || BUILD_PLAN_MAX_COUNT

/** The option types plugins declare (bot-core plugins' pluginOptions). Any option with a key may set `showWhen`. */
export const PluginOptionDef = z.discriminatedUnion("type", [
    /** Layout gap in the settings grid; holds no value. */
    z.looseObject({ type: z.literal(""), key: z.undefined().optional() }),
    z.looseObject({ type: z.literal("Label"), key, showWhen, army }),
    /** `min` and `max` make it a number field; an empty value means "use the default". */
    z.looseObject({ type: z.literal("Text"), key, default: z.string().optional(), min: z.number().optional(), max: z.number().optional(), showWhen, army }),
    z.looseObject({ type: z.literal("Checkbox"), key, default: z.boolean().optional(), showWhen, army, card }),
    /** `copyToAll` offers to copy the choice to the other plugins of the module's page: its other kingdoms, or its other events. `warnWhen` shows the option's `.warning` text while every condition holds; a switch counts as 0 or 1. */
    z.looseObject({ type: z.literal("Select"), key, selection: z.array(z.string()), default: z.union([z.string(), z.number()]).optional(), legacy: LegacyChoice.optional(), copyToAll: z.literal(true).optional(), warnWhen: z.array(condition).min(1).optional(), showWhen, army }),
    z.looseObject({ type: z.literal("Channel"), key, default: z.string().optional(), showWhen }),
    /**
     * `display` "slider" draws a slider beside the number field. `legacy` "text" says the option was a Text once: a
     * stored string reads as its number, brought into the range, and an empty or unreadable one as nothing stored.
     */
    z.looseObject({ type: z.literal("Number"), key, min: z.number(), max: z.number(), step: z.number().positive().optional(), unit: NumberUnit.optional(), display: z.literal("slider").optional(), default: z.number().optional(), legacy: z.literal("text").optional(), showWhen, army }),
    /** Items from `catalog` in the order the plugin tries them, as wodIDs. */
    z.looseObject({ type: z.literal("OrderedList"), key, catalog: ItemCatalog, default: z.array(z.number().int()), showWhen, army }),
    /**
     * `ordered` says the plugin tries the rows from the top, so the editor lets the player move them. `legacyChoice`
     * names the choice column of a list that was a Select under the same key once, 0 for off, with a Number for each
     * number column stored beside it: a stored choice reads as its one row, or as nothing stored when a number is out of range.
     * `retiredColumns` names columns the list had before; a stored row reads without them.
     */
    z.looseObject({ type: z.literal("Rows"), key, columns: z.array(RowColumn).min(1), default: z.array(RowValue), ordered: z.literal(true).optional(), legacyChoice: key.optional(), retiredColumns: z.array(key).optional(), showWhen, army, card }),
    /** One of the account's castles; null until the player picks one. `kingdom` lists only that kingdom's castles. */
    z.looseObject({ type: z.literal("CastlePicker"), key, kingdom: z.number().int().min(0).optional(), default: z.null().optional(), showWhen }),
    /** The time skips this plugin may spend; null follows the account's Skips settings. */
    z.looseObject({ type: z.literal("SkipTypes"), key, default: z.null().optional(), showWhen }),
    /** Autofill or Waves. `autofill` says which options make up the autofill, for its one-line summary. */
    z.looseObject({ type: z.literal("ArmyMode"), key, default: ArmyMode.optional(), autofill: AutofillSource, showWhen }),
    /**
     * The account's commander map, with the shared buckets a commander may go to besides a plugin. `keepsOwnList` names
     * the defence plugins that keep their own commander list while the map gives them nothing.
     */
    z.looseObject({ type: z.literal("CommanderMap"), key, default: CommanderMap, buckets: z.array(CommanderBucket), keepsOwnList: z.array(key).optional(), showWhen }),
    /** A wave plan; unset until the player writes one. */
    z.looseObject({ type: z.literal("Waves"), key, default: z.undefined().optional(), showWhen, army }),
    /** A BladeCoastSetup picked from `troops` and `tools`, the units the Blade Coast camp takes; null until the player sets it up. */
    z.looseObject({ type: z.literal("BladeCoastSetup"), key, troops: z.array(BladeCoastUnit), tools: z.array(BladeCoastTool), default: z.null().optional(), showWhen }),
    /** A BuildPlan written from `buildings`, the kinds the Build plugin can build or upgrade; empty until the player writes one. */
    z.looseObject({ type: z.literal("BuildPlan"), key, buildings: z.array(BuildingChoice), default: z.array(BuildPlanCastle).max(0), showWhen }),
])
export type PluginOptionDef = z.infer<typeof PluginOptionDef>
/** An option that holds a value: every type but the layout gap and the label. */
export type ValueOptionDef = Exclude<PluginOptionDef, { type: "" | "Label" }>
export const holdsValue = (def: PluginOptionDef): def is ValueOptionDef => def.type !== "" && def.type !== "Label"

/** What an attack plugin attacks: a kingdom and an area type of the game. */
export const AttackTarget = z.object({ kingdom: z.number().int(), areaType: z.number().int() })
export type AttackTarget = z.infer<typeof AttackTarget>

export const PluginCatalogEntry = z.object({
    key,
    force: z.boolean(),
    hidden: z.boolean(),
    options: z.array(PluginOptionDef),
    /** "attack" plugins count toward the attack plugin cap. */
    category: z.literal("attack").nullish(),
    /** Marks the plugin's commander list option. */
    checks: z.array(PluginCheckDef).optional(),
    /** Running it ends the account's beginner or peace protection. */
    breaksPeace: z.boolean().optional(),
    /** What the plugin attacks. A wave editor offers only the tools that may attack one of these; absent means every tool. */
    targets: z.array(AttackTarget).optional(),
    /**
     * The game event the plugin works in, by event id. It is switched off in the account's settings while that event
     * isn't running, and it may switch itself off once it is done (PluginFinished).
     */
    eventOnly: z.number().int().min(0).optional(),
    /** An admin turned it off for every account. Only the player app's catalog says so. */
    blocked: PluginBlock.optional(),
})

/** How many attack plugins one account may run at once. Set by an admin: a global default and a per-user override. */
export const AttackPluginCap = z.enum(["4", "8", "none"])
export type AttackPluginCap = z.infer<typeof AttackPluginCap>

/** The number of attack plugins a cap allows; null means no limit. */
export const attackPluginLimit = (cap: AttackPluginCap): number | null => cap === "none" ? null : Number(cap)

/** The game lets an account send this many attacks in any 24 hours, so the account's own daily limit is never above it. */
export const GAME_DAILY_ATTACKS = 4500

export const TOO_MANY_ATTACK_PLUGINS = "TOO_MANY_ATTACK_PLUGINS"

/** Attack plugins a settings record turns on. Force plugins don't count: nobody can turn them off. */
export const enabledAttackPlugins = (catalog: PluginCatalogEntry[], settings: PluginSettings) =>
    catalog.filter(e => e.category === "attack" && !e.force && settings[e.key]?.enabled).length
export type PluginCatalogEntry = z.infer<typeof PluginCatalogEntry>

export const OptionValue = z.union([z.string(), z.number(), z.boolean(), z.null(), CastleRef, WavePlan, z.array(z.number().int()), z.array(RowValue), CommanderMap, BladeCoastSetup, BuildPlan])
export type OptionValue = z.infer<typeof OptionValue>

export const PluginSetting = z.object({
    enabled: z.boolean(),
    options: z.record(z.string(), OptionValue),
})
export type PluginSetting = z.infer<typeof PluginSetting>

export const PluginSettings = z.record(z.string(), PluginSetting)
export type PluginSettings = z.infer<typeof PluginSettings>

/** The file a player saves an account's module settings to and loads into another account. */
export const SettingsFile = z.object({ format: z.literal("gge-command-settings"), version: z.literal(1), plugins: PluginSettings })
export type SettingsFile = z.infer<typeof SettingsFile>

/** Why a settings record was refused: a code and params the API turns into a translatable error. */
export type PluginSettingsProblem =
    | { code: "PLUGIN_UNKNOWN"; params: { plugin: string } }
    | { code: "PLUGIN_OPTION_UNKNOWN"; params: { plugin: string; option: string } }
    | { code: "PLUGIN_OPTION_RANGE"; params: { where: string; min: number | string; max: number | string } }
    | { code: "PLUGIN_OPTION_NO_VALUE" | "PLUGIN_OPTION_TEXT" | "PLUGIN_OPTION_BOOLEAN"; params: { where: string } }
    | { code: "PLUGIN_OPTION_CHOICE"; params: { where: string; last: number } }
    | { code: "PLUGIN_OPTION_STEP"; params: { where: string; step: number } }
    | { code: "PLUGIN_OPTION_LIST" | "PLUGIN_OPTION_ROWS"; params: { where: string; max: number } }
    | { code: "PLUGIN_OPTION_ROW" | "PLUGIN_OPTION_CASTLE" | "PLUGIN_OPTION_ITEM" | "PLUGIN_OPTION_ARMY"; params: { where: string } }
    | { code: "PLUGIN_ATTACK_CAP"; params: { count: number } }

export class PluginSettingsError extends Error {
    readonly problem: PluginSettingsProblem
    constructor(problem: PluginSettingsProblem) {
        super(problem.code)
        this.problem = problem
    }
}

/** `row` with its `counts` columns rounded down. What isn't a row is left for the check that refuses it. */
function wholeCounts(row: RowValue, counts: string[]): RowValue {
    const parts = counts.filter(key => typeof row?.[key] === "number" && Number.isFinite(row[key]) && !Number.isInteger(row[key]))
    return parts.length === 0 ? row : { ...row, ...Object.fromEntries(parts.map(key => [key, Math.floor(row[key] as number)])) }
}

/** `row` without the cells of the `retired` columns. What isn't a row is left for the check that refuses it. */
const withoutColumns = (row: RowValue, retired: readonly string[]): RowValue =>
    row && typeof row === "object" && retired.some(key => key in row) ? Object.fromEntries(Object.entries(row).filter(([key]) => !retired.includes(key))) : row

/** The row a list's old Select and its Numbers meant (`legacyChoice`), or undefined when they switched it off. */
function rowOfChoice({ key, columns, legacyChoice }: Extract<PluginOptionDef, { type: "Rows" }>, stored: Record<string, OptionValue | undefined>): RowValue | undefined {
    const row: RowValue = {}
    for (const column of columns) {
        const isChoice = column.key === legacyChoice && column.type === "choice"
        if (!isChoice && column.type !== "number")
            return undefined
        const value = isChoice ? Number(stored[key]) - 1 : Number(stored[column.key] ?? (column.type === "number" ? column.default : undefined))
        const [min, max] = column.type === "number" ? [column.min, column.max] : [0, isChoice ? column.selection.length - 1 : 0]
        if (!(value >= min && value <= max))
            return undefined
        row[column.key] = value
    }
    return row
}

/**
 * A plugin's stored options as its options are today: each Select with a `legacy` rule gets its choice from the
 * options it replaced, unless a choice is stored already, and the replaced options are left out. A Select that names
 * its own key in `from` reads its choice again while another option it replaced is stored. A Number that was a Text
 * reads its stored string as a number. A Rows number column counts whole things, so a stored fraction is rounded down,
 * and a cell of a column the list has retired is left out.
 */
export function readLegacy<T extends Record<string, OptionValue | undefined>>(defs: PluginOptionDef[], stored: T): T {
    const out: Record<string, OptionValue | undefined> = { ...stored }
    const current = new Set(defs.map(def => def.key))
    for (const def of defs) {
        if (def.type === "Rows" && def.legacyChoice && !Array.isArray(stored[def.key])) {
            const row = rowOfChoice(def, stored)
            delete out[def.key]
            if (row)
                out[def.key] = [row]
            for (const column of def.columns)
                delete out[column.key]
            continue
        }
        if (def.type === "Rows" && Array.isArray(stored[def.key])) {
            const counts = def.columns.filter(c => c.type === "number").map(c => c.key)
            out[def.key] = (stored[def.key] as RowValue[]).map(row => withoutColumns(wholeCounts(row, counts), def.retiredColumns ?? []))
            const column = def.columns.find(c => c.type === "castle" && c.legacyKingdom)
            if (column?.type === "castle" && column.legacyKingdom) {
                const old = column.legacyKingdom
                out[def.key] = (out[def.key] as RowValue[]).map(row => {
                    if (row[column.key] !== undefined || typeof row[old] !== "number")
                        return row
                    const { [old]: kingdom, ...rest } = row
                    return { ...rest, [column.key]: { kingdom: kingdom as number, id: MAIN_CASTLE } }
                })
            }
            continue
        }
        if (def.type === "Number" && def.legacy === "text" && typeof stored[def.key] === "string") {
            const text = (stored[def.key] as string).trim()
            if (text === "" || !Number.isFinite(Number(text)))
                delete out[def.key]
            else
                out[def.key] = Math.min(Math.max(Number(text), def.min), def.max)
            continue
        }
        if (def.type !== "Select" || !def.legacy)
            continue
        const { from, cases, otherwise } = def.legacy
        const old = (name: string) => stored[name] ?? from[name]
        const replaced = Object.keys(from).filter(name => stored[name] !== undefined)
        const chosen = typeof stored[def.key] === "number" && !(def.key in from && replaced.some(name => name !== def.key))
        if (!chosen && replaced.length > 0)
            out[def.key] = cases.find(([when]) => Object.entries(when).every(([name, value]) => old(name) === value))?.[1] ?? otherwise
        for (const name of Object.keys(from))
            if (!current.has(name))
                delete out[name]
    }
    return out as T
}

/**
 * Options a plugin had once and has no more, by plugin. An account that stored one sends it back with every save, so
 * it is left out as the options are read, and never refused as unknown.
 */
const REMOVED_OPTIONS: Record<string, readonly string[]> = {
    autoStation: ["stationReserveMinutes"],
}

/** A plugin's stored options as its options are today (`readLegacy`), without the options it no longer has. */
function readStored<T extends Record<string, OptionValue | undefined>>(entry: PluginCatalogEntry, stored: T): T {
    const out: Record<string, OptionValue | undefined> = readLegacy(entry.options, stored)
    for (const removed of REMOVED_OPTIONS[entry.key] ?? [])
        delete out[removed]
    return out as T
}

type TextDef = Extract<PluginOptionDef, { type: "Text" }>

const isBounded = (def: TextDef) => def.min !== undefined || def.max !== undefined

function checkBounds(def: TextDef, value: string, where: string) {
    if (!isBounded(def) || value === "")
        return value
    const n = Number(value)
    if (!Number.isFinite(n) || n < (def.min ?? -Infinity) || n > (def.max ?? Infinity))
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_RANGE", params: { where, min: def.min ?? "-∞", max: def.max ?? "∞" } })
    return value
}

/** Brings a saved value from before the bounds existed into range. */
function clampToBounds(def: TextDef, value: OptionValue): OptionValue {
    if (!isBounded(def) || value === "")
        return value
    const n = Number(value)
    if (!Number.isFinite(n))
        return def.default ?? ""
    return String(Math.min(Math.max(n, def.min ?? -Infinity), def.max ?? Infinity))
}

const MAX_LIST = 200
const MAX_ROWS = 200

const inRange = (n: unknown, min: number, max: number): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= min && n <= max

/** Whether `n` sits on the step grid that starts at `min`, allowing for float error. */
const onStep = (n: number, min: number, step: number | undefined) =>
    step === undefined || Math.abs((n - min) / step - Math.round((n - min) / step)) < 1e-9

function checkRow(columns: RowColumn[], row: unknown, where: string): RowValue {
    const parsed = RowValue.safeParse(row)
    if (!parsed.success || Object.keys(parsed.data).some(k => !columns.some(c => c.key === k)))
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ROW", params: { where } })
    for (const column of columns) {
        const cell = parsed.data[column.key]
        const at = `${where}.${column.key}`
        if (cell === undefined && mayBeEmpty(columns, column, parsed.data))
            continue
        if (column.type === "checkbox") {
            if (typeof cell !== "boolean")
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_BOOLEAN", params: { where: at } })
            continue
        }
        if (column.type === "choice") {
            if (!Number.isInteger(cell) || (cell as number) < 0 || (cell as number) >= column.selection.length)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_CHOICE", params: { where: at, last: column.selection.length - 1 } })
            continue
        }
        const valid = column.type === "castle" ? CastleRef.safeParse(cell).success
            : column.type === "kingdom" ? (KINGDOM_IDS as readonly unknown[]).includes(cell) && !column.exclude?.includes(cell as number)
            : column.type === "number" || Number.isInteger(cell)
        if (!valid)
            throw new PluginSettingsError({ code: column.type === "castle" ? "PLUGIN_OPTION_CASTLE" : "PLUGIN_OPTION_ITEM", params: { where: at } })
        if (column.type === "number" && !inRange(cell, column.min, column.max))
            throw new PluginSettingsError({ code: "PLUGIN_OPTION_RANGE", params: { where: at, min: column.min, max: column.max } })
    }
    return parsed.data
}

function parsedArmy<T extends OptionValue>(schema: z.ZodType<T>, value: OptionValue, where: string): T {
    const parsed = schema.safeParse(value)
    if (!parsed.success)
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ARMY", params: { where } })
    return parsed.data
}

function normalizeValue(catalog: PluginCatalogEntry[], def: PluginOptionDef, value: OptionValue, where: string): OptionValue {
    switch (def.type) {
        case "":
        case "Label":
            throw new PluginSettingsError({ code: "PLUGIN_OPTION_NO_VALUE", params: { where } })
        case "Text":
            if (typeof value !== "string")
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_TEXT", params: { where } })
            return checkBounds(def, value, where)
        case "Channel":
            if (typeof value !== "string")
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_TEXT", params: { where } })
            return value
        case "Checkbox":
            if (typeof value !== "boolean")
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_BOOLEAN", params: { where } })
            return value
        case "Select": {
            const index = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value
            if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= def.selection.length)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_CHOICE", params: { where, last: def.selection.length - 1 } })
            return index
        }
        case "Number":
            if (!inRange(value, def.min, def.max))
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_RANGE", params: { where, min: def.min, max: def.max } })
            if (!onStep(value, def.min, def.step))
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_STEP", params: { where, step: def.step! } })
            return value
        case "OrderedList":
            if (!Array.isArray(value) || value.length > MAX_LIST || !(value as unknown[]).every(Number.isInteger) || new Set(value as unknown[]).size !== value.length)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_LIST", params: { where, max: MAX_LIST } })
            return value
        case "Rows":
            if (!Array.isArray(value) || value.length > MAX_ROWS)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_ROWS", params: { where, max: MAX_ROWS } })
            return value.map((row, i) => checkRow(def.columns, row, `${where}[${i}]`))
        case "CastlePicker":
            if (value !== null && !CastleRef.safeParse(value).success)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_CASTLE", params: { where } })
            return value
        case "SkipTypes":
            return parsedArmy(SkipTypes, value, where)
        case "ArmyMode":
            return parsedArmy(ArmyMode, value, where)
        case "Waves":
            return parsedArmy(WavePlan, value, where)
        case "CommanderMap":
            return checkCommanderMap(catalog, def.buckets, value, where)
        case "BladeCoastSetup":
            return value === null ? null : checkBladeCoastSetup(def, value, where)
        case "BuildPlan":
            return checkBuildPlan(def, value, where)
    }
}

/** A plan with each castle once, and every row a building the option offers for that castle's kingdom, once, within its levels and its count. */
function checkBuildPlan({ buildings }: Extract<PluginOptionDef, { type: "BuildPlan" }>, value: OptionValue, where: string): BuildPlan {
    const parsed = BuildPlan.safeParse(value)
    if (!parsed.success)
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ITEM", params: { where } })
    if (parsed.data.length > BUILD_PLAN_MAX_CASTLES)
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ROWS", params: { where, max: BUILD_PLAN_MAX_CASTLES } })
    const byName = new Map(buildings.map(choice => [choice.name, choice]))
    const castles = new Set<string>()
    parsed.data.forEach((part, i) => {
        const at = `${where}[${i}]`
        const castle = `${part.castle.kingdom}:${part.castle.id}`
        if (castles.has(castle))
            throw new PluginSettingsError({ code: "PLUGIN_OPTION_CASTLE", params: { where: `${at}.castle` } })
        castles.add(castle)
        if (part.rows.length > BUILD_PLAN_MAX_ROWS)
            throw new PluginSettingsError({ code: "PLUGIN_OPTION_ROWS", params: { where: `${at}.rows`, max: BUILD_PLAN_MAX_ROWS } })
        const named = new Set<string>()
        part.rows.forEach((row, j) => {
            const rowAt = `${at}.rows[${j}]`
            const choice = byName.get(row.building)
            if (!choice || named.has(row.building) || !buildingFitsKingdom(choice, part.castle.kingdom))
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_ITEM", params: { where: `${rowAt}.building` } })
            named.add(row.building)
            if (row.level > choice.maxLevel)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_RANGE", params: { where: `${rowAt}.level`, min: 1, max: choice.maxLevel } })
            if (row.count > buildingCountLimit(choice))
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_RANGE", params: { where: `${rowAt}.count`, min: 1, max: buildingCountLimit(choice) } })
        })
    })
    return parsed.data
}

/** A setup whose castle is outside Berimond and whose every pick is a type and level the option offers, one tool for each defence it lowers. */
function checkBladeCoastSetup({ troops, tools }: Extract<PluginOptionDef, { type: "BladeCoastSetup" }>, value: OptionValue, where: string): BladeCoastSetup {
    const parsed = BladeCoastSetup.safeParse(value)
    if (!parsed.success)
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ITEM", params: { where } })
    const setup = parsed.data
    if (setup.castle && BLADE_COAST_EXCLUDED_KINGDOMS.includes(setup.castle.kingdom))
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_CASTLE", params: { where: `${where}.castle` } })
    const offered = <U extends BladeCoastUnit>(units: U[], choice: string) => {
        const [type, level] = choice.split("#")
        return units.find(unit => unit.type === type && unit.levels.includes(Number(level)))
    }
    if (setup.troop !== null && !offered(troops, setup.troop))
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_ITEM", params: { where: `${where}.troop` } })
    const picked = new Set<string>()
    for (const role of TOOL_ROLES) {
        const choice = setup.tools[role]
        if (choice === null)
            continue
        const tool = offered(tools, choice)
        if (!tool?.roles.includes(role) || picked.has(tool.type))
            throw new PluginSettingsError({ code: "PLUGIN_OPTION_ITEM", params: { where: `${where}.tools.${role}` } })
        picked.add(tool.type)
    }
    return setup
}

/** A plugin that sends commanders: its catalog entry marks its commander list. */
export const sendsCommanders = (entry: PluginCatalogEntry) => (entry.checks ?? []).some(check => check.type === "commanders")

/** The map as it is stored: every owner a bucket or a plugin that sends commanders, and no unowned commanders at its end. */
function checkCommanderMap(catalog: PluginCatalogEntry[], buckets: CommanderBucket[], value: OptionValue, where: string): CommanderMap {
    const parsed = CommanderMap.safeParse(value)
    if (!parsed.success)
        throw new PluginSettingsError({ code: "PLUGIN_OPTION_LIST", params: { where, max: MAX_COMMANDERS } })
    const owners = new Set([...buckets.map(bucket => bucket.key), ...catalog.filter(sendsCommanders).map(entry => entry.key)])
    const stranger = parsed.data.find(owner => owner !== "" && !owners.has(owner))
    if (stranger !== undefined)
        throw new PluginSettingsError({ code: "PLUGIN_UNKNOWN", params: { plugin: stranger } })
    return parsed.data.slice(0, parsed.data.findLastIndex(owner => owner !== "") + 1)
}

/** Brings a saved value from before the bounds existed, or of another type, into range. */
function clampNumber(def: Extract<PluginOptionDef, { type: "Number" }>, value: OptionValue): OptionValue | undefined {
    const n = typeof value === "string" && value !== "" ? Number(value) : value
    if (typeof n !== "number" || !Number.isFinite(n))
        return def.default
    return Math.min(Math.max(n, def.min), def.max)
}

/**
 * Checks settings a user submits against the catalog and returns them cleaned.
 * `attackLimit` is the owner's attack plugin cap (null for none).
 */
export function normalizePluginSettings(catalog: PluginCatalogEntry[], settings: PluginSettings, attackLimit: number | null = null): PluginSettings {
    const byKey = new Map(catalog.map(entry => [entry.key, entry]))
    const out: PluginSettings = {}
    for (const [pluginKey, setting] of Object.entries(settings)) {
        const entry = byKey.get(pluginKey)
        if (!entry || entry.hidden)
            throw new PluginSettingsError({ code: "PLUGIN_UNKNOWN", params: { plugin: pluginKey } })
        const defs = new Map(entry.options.flatMap(def => def.key ? [[def.key, def] as const] : []))
        const options: Record<string, OptionValue> = {}
        for (const [optionKey, value] of Object.entries(readStored(entry, setting.options))) {
            const def = defs.get(optionKey)
            if (!def)
                throw new PluginSettingsError({ code: "PLUGIN_OPTION_UNKNOWN", params: { plugin: pluginKey, option: optionKey } })
            options[optionKey] = normalizeValue(catalog, def, value, `${pluginKey}.${optionKey}`)
        }
        out[pluginKey] = { enabled: entry.force || setting.enabled, options }
    }
    if (attackLimit !== null && enabledAttackPlugins(catalog, out) > attackLimit)
        throw new PluginSettingsError({ code: "PLUGIN_ATTACK_CAP", params: { count: attackLimit } })
    return out
}

/** Every non-empty Channel option in these settings, named the way plugin option refusals name them. */
export function channelChoices(catalog: PluginCatalogEntry[], settings: PluginSettings) {
    const keys = new Map(catalog.map(entry => [entry.key, entry.options.filter(def => def.type === "Channel").map(def => def.key)]))
    return Object.entries(settings).flatMap(([pluginKey, setting]) =>
        (keys.get(pluginKey) ?? []).flatMap(key => {
            const value = setting.options[key]
            return typeof value === "string" && value !== "" ? [{ where: `${pluginKey}.${key}`, channel: value }] : []
        }))
}

/**
 * Every tool or troop picked in a Rows column the plugin orders from (`source`), named the way plugin option refusals
 * name them. `column` is the same for every row of one column.
 */
export function orderedItems(catalog: PluginCatalogEntry[], settings: PluginSettings) {
    const defs = new Map(catalog.map(entry => [entry.key, entry.options]))
    return Object.entries(settings).flatMap(([pluginKey, setting]) => (defs.get(pluginKey) ?? []).flatMap(def => def.type !== "Rows" ? [] : def.columns.flatMap(column => {
        const rows = setting.options[def.key]
        if ((column.type !== "tool" && column.type !== "troop") || !column.source || !Array.isArray(rows))
            return []
        const source = column.source
        return (rows as (RowValue | null)[]).flatMap((row, i) => {
            const item = row?.[column.key]
            return typeof item === "number" ? [{ where: `${pluginKey}.${def.key}[${i}].${column.key}`, column: `${pluginKey}.${def.key}.${column.key}`, item, source }] : []
        })
    })))
}

/**
 * The settings with every item that a later version replaces (`latest`, from `GameItem.supersededBy`) swapped for that
 * version, in each Rows tool or troop column the plugin orders from (`source`). A column or list that picks from what a
 * castle holds keeps the version it names, since the castle may hold only that one.
 */
export function withLatestItems(catalog: PluginCatalogEntry[], settings: PluginSettings, latest: ReadonlyMap<number, number>): PluginSettings {
    if (!latest.size)
        return settings
    const defs = new Map(catalog.map(entry => [entry.key, entry.options]))
    return Object.fromEntries(Object.entries(settings).map(([pluginKey, setting]) => {
        const options = { ...setting.options }
        for (const def of defs.get(pluginKey) ?? []) {
            const value = def.key === undefined ? undefined : options[def.key]
            if (def.type === "Rows" && Array.isArray(value))
                options[def.key] = latestRows(def.columns, value as (RowValue | null)[], latest) as RowValue[]
        }
        return [pluginKey, { ...setting, options }]
    }))
}

/** The Rows column a plugin orders up to; rows that `latestRows` joins keep the largest. */
const STOCK = "stock"

/**
 * `rows` with `withLatestItems`' swap. Rows the swap leaves naming the same item for the same castle become one row,
 * the first, with the largest stock among them, so the bot never orders one castle's item twice.
 */
function latestRows(columns: RowColumn[], rows: (RowValue | null)[], latest: ReadonlyMap<number, number>): (RowValue | null)[] {
    const items = columns.filter(column => (column.type === "tool" || column.type === "troop") && column.source).map(column => column.key)
    if (!items.length)
        return rows
    const places = columns.filter(column => column.type === "castle" || column.type === "kingdom").map(column => column.key)
    const swapped = rows.map(row => row && Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, items.includes(key) && typeof cell === "number" ? latest.get(cell) ?? cell : cell])))
    const sameAs = (i: number) => JSON.stringify([...places, ...items].map(key => {
        const cell = swapped[i]![key]
        return typeof cell === "object" ? [cell.kingdom, cell.id] : cell
    }))
    const joined = new Map<number, RowValue>()
    const dropped = new Set<number>()
    for (const group of Map.groupBy([...rows.keys()].filter(i => rows[i]), sameAs).values()) {
        if (group.length < 2 || !group.some(i => items.some(key => swapped[i]![key] !== rows[i]![key])))
            continue
        const stocks = group.map(i => swapped[i]![STOCK]).filter(stock => typeof stock === "number")
        joined.set(group[0]!, { ...swapped[group[0]!]!, ...(stocks.length && { [STOCK]: Math.max(...stocks) }) })
        group.slice(1).forEach(i => dropped.add(i))
    }
    return swapped.flatMap((row, i) => dropped.has(i) ? [] : [joined.get(i) ?? row])
}

/**
 * What a bot worker reads as botConfig.plugins: every enabled plugin (force
 * plugins always) with option defaults under the saved values. Settings for
 * plugins no longer in the catalog are ignored.
 */
export function effectivePluginConfig(catalog: PluginCatalogEntry[], settings: PluginSettings) {
    const config: Record<string, Record<string, OptionValue> & { state: true }> = {}
    for (const entry of catalog) {
        const saved = settings[entry.key]
        if (!entry.force && !saved?.enabled)
            continue
        const plugin: Record<string, OptionValue> & { state: true } = { state: true }
        for (const def of entry.options)
            if (holdsValue(def) && def.default !== undefined)
                plugin[def.key] = def.default
        Object.assign(plugin, readStored(entry, saved?.options ?? {}))
        for (const def of entry.options) {
            if (!holdsValue(def) || plugin[def.key] === undefined)
                continue
            if (def.type === "Text")
                plugin[def.key] = clampToBounds(def, plugin[def.key]!)
            else if (def.type === "Number") {
                const clamped = clampNumber(def, plugin[def.key]!)
                if (clamped === undefined)
                    delete plugin[def.key]
                else
                    plugin[def.key] = clamped
            }
        }
        config[entry.key] = plugin
    }
    return config
}
