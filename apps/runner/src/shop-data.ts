import { createRequire } from "node:module"
import { rowsOf } from "./store-names.ts"

const require = createRequire(import.meta.url)
const { capsOf } = require("@gge/bot-core/storeShop.js") as { capsOf: (currencies: unknown[], currencyCaps: unknown[]) => Map<string, number> }

/** The game's data a shop is built from: its packages and events by id, and each currency's cap. */
export type ShopData = { packages: Map<number, unknown>; eventRows: Map<number, unknown>; caps: Map<string, number> }

const byId = (rows: unknown[], key: string) => new Map(rows.map(row => [Number((row as Record<string, unknown>)[key]), row]))

/** The game's shop data from its files in `dataDir`. */
export async function readShopData(dataDir: string): Promise<ShopData> {
    const rows = (name: string) => rowsOf(dataDir, name)
    const [packages, events, currencies, currencyCaps] = await Promise.all([rows("packages"), rows("events"), rows("currencies"), rows("currencyCaps")])
    return { packages: byId(packages, "packageID"), eventRows: byId(events, "eventID"), caps: capsOf(currencies, currencyCaps) }
}
