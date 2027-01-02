import { holdsValue, mayBeEmpty, type ArmyMode, type OptionValue, type PluginCatalogEntry, type PluginOptionDef, type RowColumn, type RowValue } from "@gge/contracts"
import type { OptionValues } from "./plugin-values.ts"

/** What an option's visibility depends on: the plugin's army mode and the form's values. */
export type ShowContext = { armyMode: ArmyMode; values: Record<string, unknown> }

/** Why an option is out of sight, or undefined when it shows. A hidden option stays in its form and keeps its saved value. */
export function hiddenBy(def: PluginOptionDef, { armyMode, values }: ShowContext): "army" | "choice" | undefined {
    if ("army" in def && def.army !== undefined && def.army !== armyMode) return "army"
    if (def.type !== "" && def.showWhen !== undefined && !def.showWhen.in.includes(Number(values[def.showWhen.key]))) return "choice"
    return undefined
}

/** Whether an option's warning shows: every condition of its `warnWhen` holds in the form's values. */
export const warned = (def: PluginOptionDef, { values }: ShowContext) =>
    def.type === "Select" && def.warnWhen !== undefined && def.warnWhen.every(({ key, in: choices }) => choices.includes(Number(values[key])))

/** The options a plugin's own form draws: a check's options, such as the commander list, are drawn once for the whole module. */
export const formOptions = (entry: PluginCatalogEntry) =>
    entry.options.filter(def => !(entry.checks ?? []).some(check => check.option === def.key || check.vip === def.key))

/**
 * Options that sit together under one title. A Label starts a group and gives it its title; so does an ArmyMode option, which
 * opens the plugin's army settings and is titled by its own name. Options before the first start belong to a group with no head.
 */
export type OptionGroup = { head: PluginOptionDef | undefined; title: string | undefined; defs: PluginOptionDef[] }

export function optionGroups(options: readonly PluginOptionDef[]): OptionGroup[] {
    const groups: OptionGroup[] = [{ head: undefined, title: undefined, defs: [] }]
    for (const def of options) {
        if (def.type === "Label") groups.push({ head: def, title: def.key, defs: [] })
        else if (def.type === "ArmyMode") groups.push({ head: def, title: def.key, defs: [def] })
        else groups.at(-1)!.defs.push(def)
    }
    return groups.filter(group => group.head || group.defs.length)
}

/** Whether a group shows anything: it does while one of its options holds a value and isn't out of sight. A group of a Label alone is a heading and always shows. */
export function groupShows(group: OptionGroup, context: ShowContext): boolean {
    if (group.head?.type === "Label" && hiddenBy(group.head, context) === "army") return false
    if (!group.defs.length) return true
    return group.defs.some(def => holdsValue(def) && !hiddenBy(def, context))
}

/** The option types that take half a row. The others, such as a table or the wave editor, need the page's full width. */
const HALF_ROW: ReadonlySet<PluginOptionDef["type"]> = new Set(["", "Text", "Checkbox", "Select", "Channel", "Number", "CastlePicker"])
const SHORT_GROUP = 6

const isShort = (group: OptionGroup) =>
    group.head?.type === "Label" && group.defs.length > 0 && group.defs.every(def => HALF_ROW.has(def.type)) && group.defs.filter(holdsValue).length <= SHORT_GROUP

/** The groups a wide page draws side by side: short ones that follow each other, two by two. One left without a partner keeps the full row. */
export function pairedGroups(groups: readonly OptionGroup[], context: ShowContext): ReadonlySet<OptionGroup> {
    const paired = new Set<OptionGroup>()
    let waiting: OptionGroup | undefined
    for (const group of groups.filter(group => groupShows(group, context))) {
        if (!isShort(group)) waiting = undefined
        else if (!waiting) waiting = group
        else {
            paired.add(waiting).add(group)
            waiting = undefined
        }
    }
    return paired
}

/** An option the settings can't be saved with, as the panel names it. */
export type Invalid = { plugin: string; key: string; def: PluginOptionDef }

export const rowsComplete = (columns: readonly RowColumn[], rows: RowValue[] = []) => rows.every(row => columns.every(column => (row[column.key] !== undefined && row[column.key] !== null) || mayBeEmpty(columns, column, row)))

/** The options of a plugin that block a save: a table with a half-filled row. */
export function invalidOptions(entry: PluginCatalogEntry, options: OptionValues = {}): Invalid[] {
    return entry.options.flatMap((def): Invalid[] =>
        def.type === "Rows" && !rowsComplete(def.columns, options[def.key] as RowValue[] | undefined) ? [{ plugin: entry.key, key: def.key, def }] : [])
}

export type FooterState = { kind: "clean" } | { kind: "changes"; count: number } | { kind: "invalid"; field: Invalid }

/** What the footer says: the first option that can't be saved, else how many changes wait, else that none do. */
export function footerState(changes: number, invalid: readonly Invalid[]): FooterState {
    if (invalid[0]) return { kind: "invalid", field: invalid[0] }
    return changes > 0 ? { kind: "changes", count: changes } : { kind: "clean" }
}

/** The words a summary borrows from the page. */
export type SummaryWords = { label: (def: PluginOptionDef) => string; choice: (def: PluginOptionDef, index: number) => string; number: (value: number) => string }

/**
 * One line for a closed card: each option that is out of sight of nobody and holds something, as its name, or its name and
 * value. A switch that is off, an empty field and a table with no rows say nothing. Empty when nothing is set.
 */
export function summaryOf(group: OptionGroup, options: OptionValues, context: ShowContext, words: SummaryWords): string {
    return group.defs.flatMap((def): string[] => {
        if (!holdsValue(def) || hiddenBy(def, context)) return []
        const value: OptionValue | undefined = options[def.key]
        const name = words.label(def)
        switch (def.type) {
            case "Checkbox": return value === true ? [name] : []
            case "Select": return typeof value === "number" ? [`${name}: ${words.choice(def, value)}`] : []
            case "Number": return typeof value === "number" ? [`${name}: ${words.number(value)}`] : []
            case "Text":
            case "Channel": return typeof value === "string" && value !== "" ? [`${name}: ${value}`] : []
            case "Rows":
            case "OrderedList": return Array.isArray(value) && value.length ? [`${name}: ${words.number(value.length)}`] : []
            default: return []
        }
    }).join(" · ")
}
