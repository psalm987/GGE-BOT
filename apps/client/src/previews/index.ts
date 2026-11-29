import type { PluginCatalogEntry } from "@gge/contracts"
import { assetMonitor } from "./assetMonitor.ts"
import { bthBlacksmith } from "./bthBlacksmith.ts"
import { castleManager } from "./castleManager.ts"
import { coinFarmer } from "./coinFarmer.ts"
import { equipmentManager } from "./equipmentManager.ts"
import { eventShops } from "./eventShops.ts"
import { foodManager } from "./foodManager.ts"
import { influenceFarming } from "./influenceFarming.ts"
import { leveller } from "./leveller.ts"
import { mpBuilder } from "./mpBuilder.ts"
import { offerBuyer } from "./offerBuyer.ts"
import { orStorms } from "./orStorms.ts"
import { overseers } from "./overseers.ts"
import { recruiter } from "./recruiter.ts"

/**
 * The settings form a module that is still "soon" will have, by module id. A module with no entry here keeps the plain
 * card. An option's label and help come from the bot's catalog when it has the key, else from the client's (see keys.ts).
 */
export const PREVIEWS: Readonly<Record<string, PluginCatalogEntry>> = {
    "asset-monitor": assetMonitor,
    "castle-manager": castleManager,
    "offer-buyer": offerBuyer,
    "overseers": overseers,
    "food-manager": foodManager,
    "leveller": leveller,
    "blacksmith-event-shops": eventShops,
    "coin-farmer": coinFarmer,
    "bth-blacksmith": bthBlacksmith,
    "influence-farming": influenceFarming,
    "recruiter": recruiter,
    "equipment-manager": equipmentManager,
    "or-storms": orStorms,
    "mp-builder": mpBuilder,
}
