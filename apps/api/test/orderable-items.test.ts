import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { gameItems, pluginCatalog, pluginSettings, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

let api: Api
beforeAll(async () => {
    api = await startApi()
    await api.db.insert(pluginCatalog).values([
        { key: "toolsmith", force: false, hidden: false, options: [{ type: "Rows", key: "targets", default: [], columns: [{ key: "tool", type: "tool", source: "make" }, { key: "stock", type: "number", min: 1, max: 1_000_000 }] }] },
        { key: "buyTools", force: false, hidden: false, options: [{ type: "Rows", key: "targets", default: [], columns: [{ key: "tool", type: "tool", source: "buy" }, { key: "stock", type: "number", min: 1, max: 1_000_000 }] }] },
        { key: "troopTransfer", force: false, hidden: false, options: [{ type: "Rows", key: "tools", default: [], columns: [{ key: "tool", type: "tool" }, { key: "stock", type: "number", min: 1, max: 1_000_000 }] }] },
    ])
    await api.db.delete(gameItems)
    await api.db.insert(gameItems).values([
        { id: 611, kind: "tool", nameKey: "Ram_name", name: "Battering ram", names: { it: "Ariete" }, blocked: { make: null, buy: null } },
        { id: 641, kind: "tool", nameKey: "IronRam_name", name: "Iron ram", names: { it: "Ariete di ferro" }, blocked: { make: "rubies", buy: "notSold" } },
        { id: 256, kind: "tool", nameKey: "GloryTower_name", name: "Glory tower", names: {}, level: 1, blocked: { make: null, buy: "notSold" } },
        { id: 900, kind: "tool", nameKey: "Mantlet_name", name: "Mantlet", names: {}, level: 2, blocked: { make: null, buy: null }, supersededBy: 902 },
        { id: 901, kind: "tool", nameKey: "Mantlet_name", name: "Mantlet", names: {}, level: 2, blocked: { make: null, buy: null }, supersededBy: 902 },
        { id: 902, kind: "tool", nameKey: "Mantlet_name", name: "Mantlet", names: {}, level: 2, blocked: { make: null, buy: null } },
        { id: 903, kind: "tool", nameKey: "Mantlet_name", name: "Mantlet", names: {}, level: 3, blocked: { make: null, buy: null } },
    ])
})
afterAll(() => api.close())

const newAccount = (plugins: Record<string, unknown>) =>
    ({ name: `acc-${Math.random().toString(36).slice(2, 8)}`, serverId: 26, password: "pw", externalEvent: false, plugins }) as never
const targets = (plugin: string, tool: number) => ({ [plugin]: { enabled: true, options: { targets: [{ tool, stock: 100 }] } } })
const refusal = (promise: Promise<unknown>) => promise.then(() => undefined, (e: { code: string; message: string; data?: unknown }) => ({ code: e.code, message: e.message, data: e.data }))

describe("a tool the plugin can't order", () => {
    test("is refused as a new pick, naming the item and why", async () => {
        const p = await api.player()
        expect(await refusal(p.api.accounts.create(newAccount(targets("toolsmith", 641))))).toEqual({
            code: "BAD_REQUEST",
            message: "toolsmith.targets[0].tool: the bot can't order Iron ram #641. Costs rubies.",
            data: { code: "PLUGIN_OPTION_BLOCKED_ITEM", params: { where: "toolsmith.targets[0].tool", item: "Iron ram #641", context: "rubies" } },
        })
        expect(await p.api.accounts.list()).toEqual([])
    })

    test("is refused when added to an account that didn't have it", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount(targets("toolsmith", 611)))
        expect((await refusal(p.api.accounts.update({ id: account.id, plugins: targets("toolsmith", 641) })))?.data).toMatchObject({ code: "PLUGIN_OPTION_BLOCKED_ITEM" })
        expect((await p.api.accounts.list())[0]!.plugins.toolsmith!.options.targets).toEqual([{ tool: 611, stock: 100 }])
    })

    test("is named in the player's language", async () => {
        const p = await api.player()
        await api.db.update(users).set({ locale: "it" }).where(eq(users.id, (await p.api.auth.me())!.id))
        expect((await refusal(p.api.accounts.create(newAccount(targets("toolsmith", 641)))))?.data).toMatchObject({ params: { item: "Ariete di ferro #641" } })
    })

    test("is judged by how the plugin gets it: the armourer doesn't sell the glory tower, which the toolsmith makes", async () => {
        const p = await api.player()
        expect((await refusal(p.api.accounts.create(newAccount(targets("buyTools", 256)))))?.data).toMatchObject({ params: { item: "Glory tower #256", context: "notSold" } })
        expect(await refusal(p.api.accounts.create(newAccount(targets("toolsmith", 256))))).toBeUndefined()
    })

    test("is fine in a column that orders nothing", async () => {
        const p = await api.player()
        expect(await refusal(p.api.accounts.create(newAccount({ troopTransfer: { enabled: true, options: { tools: [{ tool: 641, stock: 100 }] } } })))).toBeUndefined()
    })

    test("an account saved with it before it was greyed out keeps it through later saves", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount(targets("toolsmith", 611)))
        await api.db.update(pluginSettings).set({ options: { targets: [{ tool: 641, stock: 100 }] } }).where(eq(pluginSettings.accountId, account.id))
        const kept = { toolsmith: { enabled: true, options: { targets: [{ tool: 641, stock: 250 }, { tool: 611, stock: 100 }] } } }
        expect((await p.api.accounts.update({ id: account.id, name: "renamed", plugins: kept })).plugins.toolsmith!.options.targets).toEqual(kept.toolsmith.options.targets)
    })
})

describe("a tool a later version replaces", () => {
    test("is stored as the highest version when a save names it", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount(targets("toolsmith", 900)))
        expect(account.plugins.toolsmith!.options.targets).toEqual([{ tool: 902, stock: 100 }])
        const [row] = await api.db.select().from(pluginSettings).where(eq(pluginSettings.accountId, account.id))
        expect(row!.options).toEqual({ targets: [{ tool: 902, stock: 100 }] })
    })

    test("an account saved on it reads as the highest version and saves again without an error", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount(targets("buyTools", 611)))
        await api.db.update(pluginSettings).set({ options: { targets: [{ tool: 901, stock: 40 }] } }).where(eq(pluginSettings.accountId, account.id))
        const [listed] = await p.api.accounts.list()
        expect(listed!.plugins.buyTools!.options.targets).toEqual([{ tool: 902, stock: 40 }])
        expect((await p.api.accounts.update({ id: account.id, plugins: listed!.plugins })).plugins.buyTools!.options.targets).toEqual([{ tool: 902, stock: 40 }])
    })

    test("joins a row that then names the same tool as another, keeping the larger stock", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount({ toolsmith: { enabled: true, options: { targets: [{ tool: 900, stock: 100 }, { tool: 903, stock: 5 }, { tool: 902, stock: 300 }] } } }))
        expect(account.plugins.toolsmith!.options.targets).toEqual([{ tool: 902, stock: 300 }, { tool: 903, stock: 5 }])
        const [row] = await api.db.select().from(pluginSettings).where(eq(pluginSettings.accountId, account.id))
        expect(row!.options).toEqual({ targets: [{ tool: 902, stock: 300 }, { tool: 903, stock: 5 }] })
    })

    test("stays as saved in a column that picks from what a castle holds", async () => {
        const p = await api.player()
        const account = await p.api.accounts.create(newAccount({ troopTransfer: { enabled: true, options: { tools: [{ tool: 900, stock: 100 }] } } }))
        expect(account.plugins.troopTransfer!.options.tools).toEqual([{ tool: 900, stock: 100 }])
    })

    test("is listed with the version that replaces it, so pickers can leave it out", async () => {
        const p = await api.player()
        const mantlets = (await p.api.catalog.gameItems({ kinds: ["tool"], locale: "en" })).filter(item => item.name === "Mantlet")
        expect(mantlets.map(item => [item.id, item.supersededBy, item.variant])).toEqual([[900, 902, null], [901, 902, null], [902, null, null], [903, null, null]])
    })

    test("its highest version keeps its level's place in the list, before the next level's item with an earlier id", async () => {
        await api.db.insert(gameItems).values({ id: 899, kind: "tool", nameKey: "Mantlet_name", name: "Mantlet", names: {}, level: 4, blocked: { make: null, buy: null } })
        const p = await api.player()
        const shown = (await p.api.catalog.gameItems({ kinds: ["tool"], locale: "en" })).filter(item => item.name === "Mantlet" && item.supersededBy === null)
        expect(shown.map(item => [item.level, item.id])).toEqual([[2, 902], [3, 903], [4, 899]])
    })
})
