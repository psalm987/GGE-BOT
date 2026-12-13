import { holdsValue, type ArmyMode, type OptionValue, type PluginCatalogEntry, type PluginOptionDef, type RowColumn, type RowValue } from "@gge/contracts"
import type { OptionValues } from "./plugin-values.ts"

/** Simple shows what a new player sets for a plugin to do anything. Advanced adds pacing, floors, ratios, retries, dry runs and the rest. */
export type PanelMode = "simple" | "advanced"

const MODE_KEY = "gge.panelMode"

export function readPanelMode(): PanelMode {
    try { return localStorage.getItem(MODE_KEY) === "advanced" ? "advanced" : "simple" } catch { return "simple" }
}
export function rememberPanelMode(mode: PanelMode) {
    try { localStorage.setItem(MODE_KEY, mode) } catch { /* the pick just isn't remembered */ }
}

export const isAdvanced = (def: PluginOptionDef) => def.type !== "" && def.advanced === true

/** What an option's visibility depends on: the panel's mode, the plugin's army mode, and the form's values. */
export type ShowContext = { mode: PanelMode; armyMode: ArmyMode; values: Record<string, unknown> }

/** Why an option is out of sight, or undefined when it shows. A hidden option stays in its form and keeps its saved value. */
export function hiddenBy(def: PluginOptionDef, { mode, armyMode, values }: ShowContext): "advanced" | "army" | "choice" | undefined {
    if (mode === "simple" && isAdvanced(def)) return "advanced"
    if ("army" in def && def.army !== undefined && def.army !== armyMode) return "army"
    if (def.type !== "" && def.showWhen !== undefined && !def.showWhen.in.includes(Number(values[def.showWhen.key]))) return "choice"
    return undefined
}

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

/** An option the settings can't be saved with, as the panel names it. */
export type Invalid = { plugin: string; key: string; def: PluginOptionDef; advanced: boolean }

export const rowsComplete = (columns: readonly RowColumn[], rows: RowValue[] = []) => rows.every(row => columns.every(column => row[column.key] !== undefined && row[column.key] !== null))

/** The options of a plugin that block a save: a table with a half-filled row. */
export function invalidOptions(entry: PluginCatalogEntry, options: OptionValues = {}): Invalid[] {
    return entry.options.flatMap((def): Invalid[] =>
        def.type === "Rows" && !rowsComplete(def.columns, options[def.key] as RowValue[] | undefined) ? [{ plugin: entry.key, key: def.key, def, advanced: isAdvanced(def) }] : [])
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
