import type { NumberUnit, PluginCatalogEntry, PluginOptionDef } from "@gge/contracts"

/**
 * The settings form a coming-soon module will have. With `tabs`, a tab's options are drawn only once it is opened, and
 * `options` holds every tab's. A tab's label is the client catalog's `previews.<plugin>.<key>`.
 */
export type Preview = PluginCatalogEntry & { tabs?: readonly { key: string; options: PluginOptionDef[] }[] }

type Own = { labelKey?: string }

/** A bold line that starts a group of options. */
export const heading = (key: string, own: Own = {}): PluginOptionDef => ({ type: "Label", key, ...own })

export const check = (key: string, value = false, own: Own = {}): PluginOptionDef => ({ type: "Checkbox", key, default: value, ...own })

export const count = (key: string, min: number, max: number, more: Own & { value?: number; step?: number; unit?: NumberUnit } = {}): PluginOptionDef => {
    const { value, ...rest } = more
    return { type: "Number", key, min, max, ...(value !== undefined && { default: value }), ...rest }
}

/** A choice from `selection`, each a slug the bot's catalog or the preview names; `value` is the index it starts on. */
export const pick = (key: string, selection: string[], value = 0, own: Own = {}): PluginOptionDef => ({ type: "Select", key, selection, default: value, ...own })

export const words = (key: string, own: Own = {}): PluginOptionDef => ({ type: "Text", key, ...own })

export const skips = (key = "skips"): PluginOptionDef => ({ type: "SkipTypes", key })

export const army = (key = "armyMode"): PluginOptionDef =>
    ({ type: "ArmyMode", key, default: "autofill", autofill: { sides: { left: true, front: true, right: true }, waves: "all", tools: [] } })

/** The four kingdoms a module works across, as checkboxes named by the catalog's own kingdom names. */
export const kingdomChecks = (prefix: string): PluginOptionDef[] =>
    [0, 1, 2, 3].map(id => check(`${prefix}${id}`, true, { labelKey: `plugins.kingdom.${id}` }))
