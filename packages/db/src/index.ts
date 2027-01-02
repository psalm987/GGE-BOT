import { fileURLToPath } from "node:url"
import { drizzle } from "drizzle-orm/node-postgres"
import { migrate } from "drizzle-orm/node-postgres/migrator"
import pg from "pg"
import * as schema from "./schema.ts"

export * from "./schema.ts"
export * from "./bot-status.ts"
export * from "./account-reports.ts"
export * from "./notifications.ts"
export * from "./outbox.ts"
export * from "./licences.ts"
export * from "./grafana-role.ts"
export * from "./game-items.ts"
export * from "./store-requests.ts"
export * from "./server-shop-events.ts"
export { schema }

export function createDb(connectionString: string) {
    // TCP keepalive lets a long-lived connection (the runner's lock) notice a dead peer.
    const pool = new pg.Pool({ connectionString, keepAlive: true })
    return Object.assign(drizzle(pool, { schema }), { $pool: pool })
}

export type Db = ReturnType<typeof createDb>

/** Postgres NOTIFY channels. */
export const CHANNELS = {
    /** Accounts, settings or owners changed: the runner reconciles (sent by triggers). */
    desired: "gge_desired",
    /** A Store request was made: the payload is its id, and the runner takes it (sent by a trigger). */
    store: "gge_store",
} as const

export const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url))

export async function runMigrations(db: Db) {
    await migrate(db, { migrationsFolder })
}
