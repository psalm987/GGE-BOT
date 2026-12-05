import { readFileSync } from "node:fs"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { sql } from "drizzle-orm"
import { pluginSettings, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

const MIGRATION = new URL("../../../packages/db/drizzle/0044_attack_pace_4s.sql", import.meta.url)
const newAccount = (name: string) => ({ name: `${name}-${Math.random().toString(36).slice(2, 8)}`, serverId: 26, password: "pw", externalEvent: false, plugins: {} })

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())

describe("migration 0044 moves untouched attack settings to the 4 + 2 s pace and the 4,500 limit", () => {
    test("rewrites only the pair saved as the old 4.5 + 2.5 defaults and a limit saved as 3500, and keeps every other key", async () => {
        const p = await api.player()
        await api.db.update(users).set({ maxBots: 8 }).where(sql`lower(${users.email}) = ${p.email.toLowerCase()}`)
        const ids = []
        for (const name of ["old-text", "old-number", "custom-delay", "custom-extra", "custom-limit", "new", "other-plugin"])
            ids.push((await p.api.accounts.create(newAccount(name))).id)
        const [oldText, oldNumber, customDelay, customExtra, customLimit, fresh, otherPlugin] = ids as [string, string, string, string, string, string, string]
        await api.db.insert(pluginSettings).values([
            { accountId: oldText, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "3500", attackDryRun: true } },
            { accountId: oldNumber, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: 4.5, attackDelayRandomizationSeconds: 2.5 } },
            { accountId: customDelay, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: "6", attackDelayRandomizationSeconds: "2.5" } },
            { accountId: customExtra, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "5" } },
            { accountId: customLimit, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "1500" } },
            { accountId: fresh, pluginKey: "attack", enabled: true, options: { attackDelaySeconds: "4", attackDelayRandomizationSeconds: "2", attackLimit: "4500" } },
            { accountId: otherPlugin, pluginKey: "attackNomads", enabled: true, options: { attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "3500" } },
        ])

        for (const statement of readFileSync(MIGRATION, "utf8").split("--> statement-breakpoint"))
            if (statement.trim())
                await api.db.execute(sql.raw(statement))

        const rows = await api.db.select().from(pluginSettings).where(sql`${pluginSettings.accountId} IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`)
        const options = (accountId: string, pluginKey = "attack") => rows.find(r => r.accountId === accountId && r.pluginKey === pluginKey)?.options
        expect(options(oldText)).toEqual({ attackDelaySeconds: "4", attackDelayRandomizationSeconds: "2", attackLimit: "4500", attackDryRun: true })
        expect(options(oldNumber)).toEqual({ attackDelaySeconds: "4", attackDelayRandomizationSeconds: "2" })
        expect(options(customDelay)).toEqual({ attackDelaySeconds: "6", attackDelayRandomizationSeconds: "2.5" })
        expect(options(customExtra)).toEqual({ attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "5" })
        expect(options(customLimit)).toEqual({ attackDelaySeconds: "4", attackDelayRandomizationSeconds: "2", attackLimit: "1500" })
        expect(options(fresh)).toEqual({ attackDelaySeconds: "4", attackDelayRandomizationSeconds: "2", attackLimit: "4500" })
        expect(options(otherPlugin, "attackNomads")).toEqual({ attackDelaySeconds: "4.5", attackDelayRandomizationSeconds: "2.5", attackLimit: "3500" })
    })
})
