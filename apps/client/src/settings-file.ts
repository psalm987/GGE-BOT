import { GGE_TRACKER_CONSENT, MAIN_CASTLE, MAIN_CASTLE_AREA_TYPES, SettingsFile, type AccountCastle, type PluginCatalogEntry, type PluginSettings } from "@gge/contracts"

type Ref = { kingdom: number; id: number }
const isRef = (value: unknown): value is Ref =>
    typeof value === "object" && value !== null && Object.keys(value).length === 2 && "kingdom" in value && "id" in value
const isRow = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const isChannel = (catalog: PluginCatalogEntry[], plugin: string, option: string) =>
    catalog.find(entry => entry.key === plugin)?.options.some(def => def.type === "Channel" && def.key === option) ?? false

/** A kingdom's main castle by its role, as its id is another one on every account. */
function byRole(value: unknown, castles: AccountCastle[]): unknown {
    if (Array.isArray(value))
        return value.map(item => byRole(item, castles))
    if (isRef(value)) {
        const castle = castles.find(c => c.kingdom === value.kingdom && c.id === value.id)
        return castle && MAIN_CASTLE_AREA_TYPES.includes(castle.type) ? { ...value, id: MAIN_CASTLE } : value
    }
    return isRow(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, byRole(item, castles)])) : value
}

/** The text of a settings file with an account's module settings. Discord channels and the gge-tracker.com consent stay out: they belong to the account. */
export function writeSettingsFile(plugins: PluginSettings, catalog: PluginCatalogEntry[], castles: AccountCastle[]): string {
    const out = Object.fromEntries(Object.entries(plugins).filter(([plugin]) => plugin !== GGE_TRACKER_CONSENT.plugin).map(([plugin, setting]) => [plugin, {
        enabled: setting.enabled,
        options: Object.fromEntries(Object.entries(setting.options)
            .filter(([option]) => !isChannel(catalog, plugin, option)).map(([option, value]) => [option, byRole(value, castles)])),
    }]))
    return JSON.stringify({ format: "gge-command-settings", version: 1, plugins: out }, null, 2)
}

export type ReadSettings = {
    /** What to save on the account: the file's modules over the account's own, which keep their Discord channels. */
    plugins: PluginSettings
    /** The file's modules, and those of them it switches on. */
    modules: string[]
    on: string[]
    /** Rows left out because they name a castle this account doesn't have. */
    skippedRows: number
}

/**
 * Reads a settings file for an account that holds `current` settings and `castles`, or null when the text isn't one.
 * With no castles known yet, rows that name one stay, and the bot says so when it can't find the castle.
 */
export function readSettingsFile(text: string, catalog: PluginCatalogEntry[], current: PluginSettings, castles: AccountCastle[]): ReadSettings | null {
    let json: unknown
    try {
        json = JSON.parse(text)
    } catch {
        return null
    }
    const file = SettingsFile.safeParse(json)
    if (!file.success)
        return null

    let skippedRows = 0
    const isForeign = (ref: Ref) => castles.length > 0 && ref.id !== MAIN_CASTLE && !castles.some(c => c.kingdom === ref.kingdom && c.id === ref.id)
    const plugins: PluginSettings = { ...current }
    const modules = Object.keys(file.data.plugins).filter(plugin => plugin !== GGE_TRACKER_CONSENT.plugin && catalog.some(entry => entry.key === plugin && !entry.hidden))
    for (const plugin of modules) {
        const { enabled, options } = file.data.plugins[plugin]!
        const known = catalog.find(entry => entry.key === plugin)!.options.flatMap(def => "key" in def ? [def.key] : [])
        const own = Object.entries(current[plugin]?.options ?? {}).filter(([option]) => isChannel(catalog, plugin, option))
        const taken = Object.entries(options).filter(([option]) => known.includes(option) && !isChannel(catalog, plugin, option)).map(([option, value]) => {
            if (!Array.isArray(value))
                return [option, value] as const
            const kept = (value as unknown[]).filter(row => !(isRow(row) && Object.values(row).some(cell => isRef(cell) && isForeign(cell))))
            skippedRows += value.length - kept.length
            return [option, kept as typeof value] as const
        })
        plugins[plugin] = { enabled, options: Object.fromEntries([...taken, ...own]) }
    }
    return { plugins, modules, on: modules.filter(plugin => plugins[plugin]!.enabled), skippedRows }
}
