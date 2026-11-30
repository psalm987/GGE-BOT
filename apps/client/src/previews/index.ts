import type { PluginCatalogEntry } from "@gge/contracts"
import { assetMonitor } from "./assetMonitor.ts"

/**
 * The settings form a module that is still "soon" will have, by module id. A module with no entry here keeps the plain
 * card. An option's label and help come from the bot's catalog when it has the key, else from `previews.<plugin>.<key>` in the client's.
 */
export const PREVIEWS: Readonly<Record<string, PluginCatalogEntry>> = {
    "asset-monitor": assetMonitor,
}
