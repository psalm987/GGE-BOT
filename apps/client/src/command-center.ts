import { GAME_DAILY_ATTACKS, type PluginCatalogEntry, type PublicAccount } from "@gge/contracts"

export function dailyAttackCap(account: Pick<PublicAccount, "plugins">, catalog: readonly PluginCatalogEntry[]): number | null {
    const saved = account.plugins.attack?.options.attackLimit
    const fallback = catalog.find(entry => entry.key === "attack")?.options.flatMap(def => def.key === "attackLimit" && def.type === "Text" ? def.default ?? [] : [])[0]
    const limit = Number(saved || fallback)
    return Number.isFinite(limit) && limit > 0 ? Math.min(limit, GAME_DAILY_ATTACKS) : null
}
