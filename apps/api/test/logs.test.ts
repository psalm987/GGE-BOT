import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { sql } from "drizzle-orm"
import { botLogs, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

const newAccount = (name: string, serverId = 26) => ({ name: `${name}-${Math.random().toString(36).slice(2, 8)}`, serverId, password: "pw", externalEvent: false, plugins: {} })
const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string }) => e.code)
const parts = (tag: string) => ["[12:00] ", "[", tag, "] ", "hello"]

let api: Api
let boss: Awaited<ReturnType<Api["signedInAdmin"]>>
beforeAll(async () => {
    api = await startApi()
    boss = await api.signedInAdmin()
})
afterAll(() => api.close())

/** A confirmed player allowed enough bots for a test. */
async function playerWithBots() {
    const p = await api.player()
    await api.db.update(users).set({ maxBots: 5 }).where(sql`lower(${users.email}) = ${p.email.toLowerCase()}`)
    return p
}

describe("the global log feed", () => {
    async function setup() {
        const alice = await playerWithBots()
        const bob = await playerWithBots()
        const [a1, a2] = [await alice.api.accounts.create(newAccount("alice-one")), await alice.api.accounts.create(newAccount("alice-two", 27))]
        const b1 = await bob.api.accounts.create(newAccount("bob-one"))
        const line = (accountId: string, level: number, tag: string | null, message: string) =>
            ({ accountId, level, message, plugin: tag, parts: tag ? parts(tag) : null })
        await api.db.insert(botLogs).values([
            line(a1.id, 0, "attack", "a1 attack info"),
            line(a1.id, 2, "attackNomads", "a1 nomads error"),
            line(a2.id, 1, "attack", "a2 attack warn"),
            line(a2.id, 0, null, "a2 untagged"),
            line(b1.id, 0, "attack", "b1 secret"),
            line(a1.id, 0, "ggeBot", "a1 core"),
        ])
        return { alice, bob, a1, a2, b1 }
    }
    const messages = (lines: { message: string }[]) => lines.map(l => l.message)

    test("shows the owner's lines across accounts, newest first, and never another player's", async () => {
        const { alice, bob, b1 } = await setup()

        const mine = await alice.api.logs.feed({})
        expect(messages(mine)).toEqual(["a1 core", "a2 untagged", "a2 attack warn", "a1 nomads error", "a1 attack info"])
        expect(mine[0]).toMatchObject({ plugin: "ggeBot", level: 0 })
        expect(messages(await bob.api.logs.feed({}))).toEqual(["b1 secret"])

        const probing = await alice.api.logs.feed({ accountIds: [b1.id] })
        expect(probing).toEqual([])
    })

    test("the not-now level, 3, filters and counts like any other", async () => {
        const { alice, a1 } = await setup()
        await api.db.insert(botLogs).values([
            { accountId: a1.id, level: 3, message: "a1 cooling down", plugin: "ggeBot", parts: parts("ggeBot") },
            { accountId: a1.id, level: 3, message: "a1 no resources", plugin: "ggeBot", parts: parts("ggeBot") },
        ])
        expect(messages(await alice.api.logs.feed({ levels: [3] }))).toEqual(["a1 no resources", "a1 cooling down"])
        expect(messages(await alice.api.logs.feed({ levels: [2, 3] }))).toEqual(["a1 no resources", "a1 cooling down", "a1 nomads error"])
        expect((await alice.api.logs.facets()).levels.find(l => l.level === 3)?.count).toBe(2)
        expect(await codeOf(alice.api.logs.feed({ levels: [4 as 3] }))).toBe("BAD_REQUEST")
    })

    test("a foreign account id passed alongside one's own adds nothing", async () => {
        const { alice, a1, b1 } = await setup()
        const lines = await alice.api.logs.feed({ accountIds: [a1.id, b1.id] })
        expect(new Set(lines.map(l => l.accountId))).toEqual(new Set([a1.id]))
        expect(messages(lines)).not.toContain("b1 secret")
    })

    test("filters by account, level and plugin, alone and together", async () => {
        const { alice, a1, a2 } = await setup()

        expect(messages(await alice.api.logs.feed({ accountIds: [a2.id] }))).toEqual(["a2 untagged", "a2 attack warn"])
        expect(messages(await alice.api.logs.feed({ levels: [1, 2] }))).toEqual(["a2 attack warn", "a1 nomads error"])
        expect(messages(await alice.api.logs.feed({ plugins: ["attack"] }))).toEqual(["a2 attack warn", "a1 attack info"])
        expect(messages(await alice.api.logs.feed({ plugins: ["attack", "ggeBot"], levels: [0], accountIds: [a1.id] })))
            .toEqual(["a1 core", "a1 attack info"])
    })

    test("before returns the next older page", async () => {
        const { alice } = await setup()

        const first = await alice.api.logs.feed({ limit: 2 })
        const second = await alice.api.logs.feed({ limit: 2, before: first.at(-1)!.id })
        const third = await alice.api.logs.feed({ limit: 2, before: second.at(-1)!.id })

        expect(messages(first)).toEqual(["a1 core", "a2 untagged"])
        expect(messages(second)).toEqual(["a2 attack warn", "a1 nomads error"])
        expect(messages(third)).toEqual(["a1 attack info"])
    })

    test("from and to keep only lines written inside the window, ends included, alongside the other filters", async () => {
        const { alice, a1 } = await setup()
        const at = (iso: string) => new Date(iso)
        await api.db.insert(botLogs).values([
            { accountId: a1.id, level: 0, message: "a1 day one", plugin: "attack", parts: parts("attack"), ts: at("2026-03-01T10:00:00Z") },
            { accountId: a1.id, level: 0, message: "a1 day two", plugin: "attack", parts: parts("attack"), ts: at("2026-03-02T10:00:00Z") },
            { accountId: a1.id, level: 2, message: "a1 day two error", plugin: "attack", parts: parts("attack"), ts: at("2026-03-02T11:00:00Z") },
        ])

        const window = { from: at("2026-03-02T10:00:00Z"), to: at("2026-03-02T11:00:00Z") }
        expect(new Set(messages(await alice.api.logs.feed(window)))).toEqual(new Set(["a1 day two", "a1 day two error"]))
        expect(messages(await alice.api.logs.feed({ ...window, levels: [2] }))).toEqual(["a1 day two error"])
        expect(messages(await alice.api.logs.feed({ to: at("2026-03-01T23:00:00Z") }))).toEqual(["a1 day one"])
        expect(messages(await alice.api.logs.feed({ from: at("2026-03-02T10:30:00Z"), to: at("2026-03-02T10:31:00Z") }))).toEqual([])
        expect(await alice.api.logs.feed({ from: at("2026-03-01T00:00:00Z") })).toHaveLength(8)
    })

    test("facets count only the owner's lines, with account names and server labels", async () => {
        const { alice, a1: one, a2: two } = await setup()

        const facets = await alice.api.logs.facets()

        expect(facets.total).toBe(5)
        expect(facets.accounts).toEqual([
            { id: one.id, name: one.name, serverLabel: "India 1", count: 3 },
            { id: two.id, name: two.name, serverLabel: "Germany 1", count: 2 },
        ])
        expect(facets.plugins).toEqual([{ key: "attack", count: 2 }, { key: "attackNomads", count: 1 }, { key: "ggeBot", count: 1 }])
        expect(facets.levels).toEqual([{ level: 0, count: 3 }, { level: 1, count: 1 }, { level: 2, count: 1 }])
    })

    test("a player without a confirmed email, or signed out, gets nothing", async () => {
        const newcomer = await api.signup()
        expect(await codeOf(newcomer.api.logs.feed({}))).toBe("FORBIDDEN")
        expect(await codeOf(api.client().api.logs.facets())).toBe("UNAUTHORIZED")
    })

    test("an admin reads a chosen player's feed and facets; a player cannot", async () => {
        const { alice, bob } = await setup()
        const aliceId = (await alice.api.auth.me())!.id

        expect(messages(await boss.api.logs.feed({ ownerId: aliceId, levels: [2] }))).toEqual(["a1 nomads error"])
        expect((await boss.api.logs.facets({ ownerId: aliceId })).total).toBe(5)
        const bobId = (await bob.api.auth.me())!.id
        expect(messages(await boss.api.logs.feed({ ownerId: bobId }))).toEqual(["b1 secret"])
        expect(await codeOf(api.admin().api.logs.feed({ ownerId: aliceId }))).toBe("UNAUTHORIZED")
    })
})

describe("the plugin backfill in migration 0017", () => {
    test("tags old lines from their parts and leaves other shapes alone", async () => {
        const alice = await playerWithBots()
        const acc = await alice.api.accounts.create(newAccount("backfill"))
        const [good, bare, notBracket, numeric, nullParts] = await api.db.insert(botLogs).values([
            { accountId: acc.id, level: 0, message: "good", parts: parts("attack") },
            { accountId: acc.id, level: 0, message: "bare", parts: ["only"] },
            { accountId: acc.id, level: 0, message: "no bracket", parts: ["[t] ", "(", "x", "]"] },
            { accountId: acc.id, level: 0, message: "numeric", parts: ["[t] ", "[", 5, "]"] },
            { accountId: acc.id, level: 0, message: "no parts", parts: null },
        ]).returning({ id: botLogs.id })

        await api.db.execute(sql`
            UPDATE bot_logs SET plugin = parts->>2
            WHERE parts->>1 = '[' AND jsonb_typeof(parts->2) = 'string' AND parts->>2 <> '' AND account_id = ${acc.id}`)

        const rows = await api.db.select({ id: botLogs.id, plugin: botLogs.plugin }).from(botLogs).orderBy(botLogs.id)
        const plugin = (id: number) => rows.find(r => r.id === id)?.plugin
        expect([good, bare, notBracket, numeric, nullParts].map(r => plugin(r!.id))).toEqual(["attack", null, null, null, null])
    })
})

describe("what the dashboard counts", () => {
    const hit = (accountId: string, ts: Date, level = 0) =>
        ({ accountId, ts, level, message: "Hitting target", plugin: "attackNomads", parts: ["[12:00] ", "[", "attackNomads", "] ", "hittingTargetAttack", "C", 1] })
    const other = (accountId: string, ts: Date, level: number, key: string) =>
        ({ accountId, ts, level, message: key, plugin: "ggeBot", parts: ["[12:00] ", "[", "ggeBot", "] ", key] })
    const ago = (hours: number) => new Date(Date.now() - hours * 3600_000)

    test("counts attacks in the last 24 hours and errors in the last 7 days, for the caller's accounts only", async () => {
        const alice = await playerWithBots()
        const bob = await playerWithBots()
        const [a1, a2] = [await alice.api.accounts.create(newAccount("alice-one")), await alice.api.accounts.create(newAccount("alice-two", 27))]
        const b1 = await bob.api.accounts.create(newAccount("bob-one"))
        await api.db.insert(botLogs).values([
            hit(a1.id, ago(1)), hit(a1.id, ago(23)), hit(a1.id, ago(25)),
            other(a1.id, ago(30), 2, "closedReason"), other(a1.id, ago(2), 2, "closedReason"), other(a1.id, ago(2), 3, "cra"), other(a1.id, ago(2), 1, "cra"),
            hit(a2.id, ago(2)),
            hit(b1.id, ago(1)), hit(b1.id, ago(1)),
        ])
        const { accounts } = await alice.api.logs.activity()
        expect(accounts.toSorted((x, y) => x.accountId.localeCompare(y.accountId))).toEqual([
            { accountId: a1.id, attacks: 2, attacksComplete: true, errors: 2, errorsComplete: true },
            { accountId: a2.id, attacks: 1, attacksComplete: true, errors: 0, errorsComplete: true },
        ].toSorted((x, y) => x.accountId.localeCompare(y.accountId)))
        expect((await bob.api.logs.activity()).accounts).toEqual([{ accountId: b1.id, attacks: 2, attacksComplete: true, errors: 0, errorsComplete: true }])
    })

    test("a count is a floor once the cap on kept lines has dropped what the window may hold", async () => {
        const p = await playerWithBots()
        const capped = await p.api.accounts.create(newAccount("capped"))
        const roomy = await p.api.accounts.create(newAccount("roomy", 27))
        await api.db.insert(botLogs).values([
            ...Array.from({ length: 500 }, (_, i) => hit(capped.id, ago(1 + i / 100))),
            ...Array.from({ length: 499 }, () => hit(roomy.id, ago(2))),
        ])
        const { accounts } = await p.api.logs.activity()
        expect(accounts.find(a => a.accountId === capped.id)).toMatchObject({ attacks: 500, attacksComplete: false, errorsComplete: false })
        expect(accounts.find(a => a.accountId === roomy.id)).toMatchObject({ attacks: 499, attacksComplete: true, errorsComplete: true })
    })

    test("a player sees the newest 500 lines of each account, and an admin every kept one", async () => {
        const p = await playerWithBots()
        const busy = await p.api.accounts.create(newAccount("busy"))
        const calm = await p.api.accounts.create(newAccount("calm", 27))
        const line = (accountId: string, message: string) => ({ accountId, level: 0, message, plugin: "attack", parts: null })
        await api.db.insert(botLogs).values([...Array.from({ length: 620 }, (_, i) => line(busy.id, `busy ${i}`)), line(calm.id, "calm")])
        const ownerId = (await p.api.auth.me())!.id

        const first = await p.api.logs.feed({ accountIds: [busy.id], limit: 500 })
        expect(first).toHaveLength(500)
        expect(first.at(-1)!.message).toBe("busy 120")
        expect(await p.api.logs.feed({ accountIds: [busy.id], before: first.at(-1)!.id })).toEqual([])
        expect((await p.api.logs.facets()).total).toBe(501)
        expect((await p.api.logs.activity()).accounts.find(a => a.accountId === busy.id)).toMatchObject({ errorsComplete: false })
        expect((await p.api.account.exportData()).logs).toHaveLength(501)

        expect(await boss.api.logs.feed({ ownerId, accountIds: [busy.id], before: first.at(-1)!.id, limit: 500 })).toHaveLength(120)
        expect((await boss.api.logs.facets({ ownerId })).total).toBe(621)
    })

    test("a signed-out caller is refused", async () => {
        expect(await codeOf(api.client().api.logs.activity())).toBe("UNAUTHORIZED")
    })
})
