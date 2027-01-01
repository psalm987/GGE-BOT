import { MODULES, moduleOfPlugin, type ModuleDef, type PluginCatalogEntry, type PluginSettings } from "@gge/contracts"

export type RunningPlugin = { entry: PluginCatalogEntry; module: ModuleDef }

/** The plugins that are on and that the player can turn off, in the sidebar's order. Those that always run are left out. */
export function runningPlugins(catalog: readonly PluginCatalogEntry[], saved: PluginSettings): RunningPlugin[] {
    return catalog.flatMap(entry => {
        const module = moduleOfPlugin(entry.key)
        return module && !entry.hidden && !entry.force && saved[entry.key]?.enabled ? [{ entry, module }] : []
    }).sort((a, b) => MODULES.indexOf(a.module) - MODULES.indexOf(b.module) || a.module.plugins.indexOf(a.entry.key) - b.module.plugins.indexOf(b.entry.key))
}

/** The account's whole plugin settings with the plugins in `off` turned off and every option kept. */
export const withTurnedOff = (saved: PluginSettings, off: ReadonlySet<string>): PluginSettings =>
    Object.fromEntries(Object.entries(saved).map(([key, setting]) => [key, off.has(key) ? { ...setting, enabled: false } : setting]))
