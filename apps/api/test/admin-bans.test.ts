import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { eq } from "drizzle-orm"
import type { BanSnapshot } from "@gge/contracts"
import { auditLog, banReports, botLogs, botRuns, gameAccounts, pluginSettings, proxies, users } from "@gge/db"
import { attacksBefore } from "../src/services/bans.ts"
import { startApi, type Api } from "./harness.ts"

const HOUR = 3600_000, DAY = 24 * HOUR
const now = Date.now()
const ago = (ms: number) => new Date(now - ms)
let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
let player: Awaited<ReturnType<Api["player"]>>
let ownerId: string
let proxyId: string

const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string }) => e.code)
const MISSING = "00000000-0000-4000-8000-000000000000"

beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
    player = await api.player("warlord")
    ownerId = (await admin.api.users.list({ search: "warlord" })).items[0]!.id
    const [proxy] = await api.db.insert(proxies).values({ label: "Paris", urlSealed: Buffer.from("sealed"), hostHint: "http://proxy.test:8080" }).returning()
    proxyId = proxy!.id
})
afterEach(async () => { await api.db.delete(banReports); await api.db.delete(gameAccounts); await api.db.delete(auditLog) })
afterAll(async () => { await api.db.delete(proxies); await api.close() })

async function account(name: string, more: Partial<typeof gameAccounts.$inferInsert> = {}) {
    const [row] = await api.db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: Buffer.from("x"), ...more }).returning()
    return row!.id
}
const attack = (at: Date) => ({ ts: at.toISOString(), level: 0, message: "attack", parts: ["[", "12:00", "] [", "attackKhan", "hittingTargetAttack"], plugin: "attackKhan" })
const quiet = (at: Date) => ({ ts: at.toISOString(), level: 0, message: "line", parts: ["line"], plugin: null })
const snapshot = (more: Partial<BanSnapshot> = {}): BanSnapshot => ({
    version: 1, reason: "IS_BANNED", runnerVersion: "1.2.3", humanize: {}, plugins: { attack: {}, attackKhan: { horse: "2" } }, proxy: null, runs: [], problems: [], logs: [], ...more,
})
async function ban(accountId: string, more: Partial<typeof banReports.$inferInsert> = {}) {
    const [of] = await api.db.select().from(gameAccounts).where(eq(gameAccounts.id, accountId))
    const [row] = await api.db.insert(banReports).values({ accountId, ownerId: of!.ownerId, accountName: of!.name, serverId: of!.serverId, detectedAt: ago(HOUR), lastPlayedAt: ago(5 * HOUR), snapshot: snapshot(), ...more }).returning()
    return row!.id
}

describe("bans.list", () => {
    test("a ban that refused several logins is listed once, by its first report", async () => {
        const id = await account("Ironhold")
        const first = await ban(id, { detectedAt: ago(4 * HOUR), snapshot: snapshot({ proxy: { id: proxyId, label: "Paris", hostHint: "http://proxy.test:8080" }, logs: [quiet(ago(7 * HOUR)), attack(ago(5.5 * HOUR)), attack(ago(6.5 * HOUR))] }) })
        await ban(id, { detectedAt: ago(3 * HOUR) })
        await ban(id, { detectedAt: ago(2 * HOUR) })
        const earlier = await ban(id, { detectedAt: ago(30 * DAY), lastPlayedAt: ago(31 * DAY) })

        const { items, total } = await admin.api.bans.list({})

        expect(total).toBe(2)
        expect(items.map(b => [b.reportId, b.repeats])).toEqual([[first, 2], [earlier, 0]])
        expect(items[0]).toMatchObject({
            account: "Ironhold", owner: "warlord", serverLabel: "India 1", detectedAt: ago(4 * HOUR), lastPlayedAt: ago(5 * HOUR), proxyLabel: "Paris",
            pluginCount: 1, attacks: { count: 1, atLeast: false },
        })
    })

    test("reports with no known last play are one ban too", async () => {
        const id = await account("Unknown")
        const first = await ban(id, { detectedAt: ago(4 * HOUR), lastPlayedAt: null })
        await ban(id, { detectedAt: ago(3 * HOUR), lastPlayedAt: null })
        expect((await admin.api.bans.list({})).items).toMatchObject([{ reportId: first, repeats: 1, lastPlayedAt: null, attacks: null }])
    })

    test("a repeat whose last play is worked out differently later is still the same ban, and a ban after more play is a new one", async () => {
        const id = await account("Ironhold")
        const first = await ban(id, { detectedAt: ago(20 * DAY), lastPlayedAt: ago(20 * DAY + 5 * HOUR) })
        await ban(id, { detectedAt: ago(12 * DAY), lastPlayedAt: ago(20 * DAY + HOUR) })
        await ban(id, { detectedAt: ago(11 * DAY), lastPlayedAt: new Date(now - 20 * DAY + 2000) })
        await ban(id, { detectedAt: ago(10 * DAY), lastPlayedAt: null })
        const next = await ban(id, { detectedAt: ago(DAY), lastPlayedAt: ago(2 * DAY) })

        expect((await admin.api.bans.list({})).items.map(b => [b.reportId, b.repeats])).toEqual([[next, 0], [first, 3]])
        expect((await admin.api.bans.get({ id: first })).repeatedAt).toEqual([ago(12 * DAY), ago(11 * DAY), ago(10 * DAY)])
        expect((await admin.api.bans.get({ id: next })).repeatedAt).toEqual([])
    })

    test("a banned run without a report is listed, and one with a report isn't listed twice", async () => {
        const id = await account("Oldban")
        const [bare, reported] = await api.db.insert(botRuns).values([
            { accountId: id, startedAt: ago(40 * DAY), endedAt: ago(40 * DAY), endReason: "banned" },
            { accountId: id, startedAt: ago(HOUR), endedAt: ago(HOUR), endReason: "banned" },
            { accountId: id, startedAt: ago(DAY), endedAt: ago(DAY), endReason: "crash" },
        ]).returning()
        const report = await ban(id, { runId: reported!.id })

        expect((await admin.api.bans.list({})).items).toMatchObject([
            { key: report, reportId: report },
            { key: `run-${bare!.id}`, reportId: null, proxyLabel: null, pluginCount: null, attacks: null, detectedAt: ago(40 * DAY) },
        ])
        await api.db.delete(botRuns).where(eq(botRuns.id, reported!.id))
        expect((await admin.api.bans.list({})).items.filter(b => b.reportId)).toHaveLength(1)
    })

    test("filters by text, server, account, plugin and proxy, and pages", async () => {
        const one = await account("50% off"), two = await account("Ravenmoor", { serverId: 27 })
        const first = await ban(one, { detectedAt: ago(2 * HOUR), snapshot: snapshot({ plugins: { feast: {} } }) })
        const second = await ban(two, { snapshot: snapshot({ proxy: { id: proxyId, label: "Paris", hostHint: "h" } }) })
        const ids = async (input: Parameters<typeof admin.api.bans.list>[0]) => (await admin.api.bans.list(input)).items.map(b => b.reportId)

        expect(await ids({ search: "0%" })).toEqual([first])
        expect(await ids({ search: "WARL" })).toEqual([second, first])
        expect(await ids({ serverId: 27 })).toEqual([second])
        expect(await ids({ accountId: one })).toEqual([first])
        expect(await ids({ plugin: "feast" })).toEqual([first])
        expect(await ids({ proxyId })).toEqual([second])
        expect(await admin.api.bans.list({ limit: 1, offset: 1 })).toMatchObject({ total: 2, items: [{ reportId: first }], plugins: ["attackKhan", "feast"] })
    })
})

describe("what bans share", () => {
    test("counts a game login once, leaves out the plugins every bot runs, and sets each share beside the running accounts", async () => {
        const paris = { id: proxyId, label: "Paris", hostHint: "h" }
        for (const n of [1, 2, 3, 4])
            await ban(await account(`banned ${n}`), { detectedAt: ago(n * HOUR), snapshot: snapshot(n === 1 ? { proxy: paris } : { plugins: { attack: {}, feast: {} } }) })
        const main = await account("Twin"), twin = await account("twin", { externalEvent: true })
        await ban(main, { detectedAt: ago(10 * HOUR) })
        expect((await admin.api.bans.list({ search: "banned" })).shares, "four bans are too few").toBeNull()
        await ban(twin, { detectedAt: ago(9 * HOUR), snapshot: snapshot({ proxy: paris }) })

        const running = await account("running", { desiredState: "running", proxyId }), other = await account("other", { desiredState: "running" })
        await account("RUNNING", { desiredState: "running", externalEvent: true })
        await api.db.insert(pluginSettings).values([
            { accountId: running, pluginKey: "attackKhan", enabled: true }, { accountId: other, pluginKey: "attackKhan", enabled: false }, { accountId: other, pluginKey: "feast", enabled: true },
        ])

        expect((await admin.api.bans.list({})).shares).toEqual({
            bans: 5, running: 3,
            plugins: [{ key: "feast", bans: 3, running: 1 }, { key: "attackKhan", bans: 2, running: 1 }],
            proxies: [{ id: proxyId, label: "Paris", bans: 2, running: 2 }],
        })
    })
})

describe("attacks before a ban", () => {
    const played = ago(5 * HOUR), found = ago(HOUR)
    const full = (oldest: Date) => [quiet(oldest), ...Array.from({ length: 498 }, () => quiet(played)), attack(played)]

    test("are a floor when the kept lines start inside the hour", () => {
        expect(attacksBefore(full(ago(5.5 * HOUR)), played, found)).toEqual({ count: 1, atLeast: true })
        expect(attacksBefore(full(ago(7 * HOUR)), played, found)).toEqual({ count: 1, atLeast: false })
        expect(attacksBefore([attack(played)], played, found), "below the cap nothing was dropped").toEqual({ count: 1, atLeast: false })
    })
    test("are a floor when the ban was found after the lines ran out of days", () => {
        expect(attacksBefore([], ago(8 * DAY), ago(0))).toEqual({ count: 0, atLeast: true })
    })
})

describe("one ban", () => {
    test("has its report, when the ban came up again, and the player's edits since the last play", async () => {
        const id = await account("Ironhold")
        const report = await ban(id, { detectedAt: ago(4 * HOUR) })
        await ban(id, { detectedAt: ago(2 * HOUR) })
        await api.db.insert(auditLog).values([10, 4.5, 3].map(hours => ({ action: "account.update", targetType: "account", targetId: id, ts: ago(hours * HOUR), meta: { fields: ["plugins"] } })))
        await api.db.insert(auditLog).values({ action: "account.update", targetType: "account", targetId: id, ts: ago(4.2 * HOUR), meta: { fields: ["password"] } })

        expect(await admin.api.bans.get({ id: report })).toMatchObject({
            id: report, account: "Ironhold", owner: "warlord", note: null, snapshot: snapshot(), repeatedAt: [ago(2 * HOUR)], editedAt: [ago(4.5 * HOUR)],
        })
        expect(await codeOf(admin.api.bans.get({ id: MISSING }))).toBe("NOT_FOUND")
    })

    test("outlives a removed account, with its settings and log, and goes with the player", async () => {
        const leaver = await api.player("leaver")
        const leaverId = (await leaver.api.auth.me())!.id
        const id = await account("Stonewatch", { ownerId: leaverId })
        const kept = snapshot({ offPlugins: { feast: { min: "5" } }, schedule: null, externalEvent: false, logs: [attack(ago(5.5 * HOUR))] })
        const report = await ban(id, { snapshot: kept })
        expect(await admin.api.bans.get({ id: report })).toMatchObject({ accountRemoved: false })

        await leaver.api.accounts.remove({ ids: [id] })

        expect((await admin.api.bans.list({ search: "stonewatch", serverId: 26 })).items).toMatchObject([{ reportId: report, accountId: id, account: "Stonewatch", accountRemoved: true, owner: "leaver", serverLabel: "India 1", attacks: { count: 1 } }])
        expect(await admin.api.bans.get({ id: report })).toMatchObject({ account: "Stonewatch", accountRemoved: true, snapshot: kept })
        expect((await leaver.api.account.exportData()).banReports).toMatchObject([{ accountId: id, accountName: "Stonewatch", offPlugins: { feast: { min: "5" } } }])

        await api.db.delete(users).where(eq(users.id, leaverId))
        expect(await codeOf(admin.api.bans.get({ id: report }))).toBe("NOT_FOUND")
    })

    test("removing an account saves what its bot was doing, apart from the bans", async () => {
        const leaver = await api.player("mover")
        const leaverId = (await leaver.api.auth.me())!.id
        const id = await account("Ravenmoor", { ownerId: leaverId })
        await api.db.insert(botRuns).values({ accountId: id, startedAt: ago(10 * DAY), loggedInAt: ago(10 * DAY), endedAt: ago(9 * DAY), endReason: "stopped" })
        await api.db.insert(botLogs).values(Array.from({ length: 620 }, (_, i) => ({ accountId: id, level: 2, message: `line ${i}`, plugin: "attack", parts: null })))
        const before = await admin.api.bans.list({})

        await leaver.api.accounts.remove({ ids: [id] })

        expect((await admin.api.bans.list({})).total, "it is no ban").toBe(before.total)
        const { items, shares } = await admin.api.bans.list({ kind: "removed", search: "ravenmoor" })
        expect(items).toMatchObject([{ accountId: id, account: "Ravenmoor", accountRemoved: true, owner: "mover" }])
        expect(shares).toBeNull()
        const report = await admin.api.bans.get({ id: items[0]!.reportId! })
        expect(report).toMatchObject({ kind: "removed", bannedUntil: null, snapshot: { reason: "ACCOUNT_REMOVED", runs: [{ endReason: "stopped" }] } })
        expect(report.snapshot.logs).toHaveLength(620)
        const exported = await leaver.api.account.exportData()
        expect(exported.banReports).toEqual([])
        expect(exported.removedAccounts).toMatchObject([{ accountId: id, accountName: "Ravenmoor" }])
        expect(exported.removedAccounts[0]!.logs).toHaveLength(500)

        await api.db.delete(users).where(eq(users.id, leaverId))
        expect(await codeOf(admin.api.bans.get({ id: report.id }))).toBe("NOT_FOUND")
    })

    test("takes a note, which an empty one clears, and the audit entry is the account's and leaves the text out", async () => {
        const id = await account("Ironhold")
        const report = await ban(id)
        await admin.api.bans.setNote({ id: report, note: "  Khan at night  " })
        expect((await admin.api.bans.get({ id: report })).note).toBe("Khan at night")
        const entries = await admin.api.audit.list({ targetId: id })
        expect(entries).toMatchObject([{ actor: "boss", action: "admin.ban.note", targetType: "account", meta: { banReportId: report } }])
        expect(JSON.stringify(entries)).not.toContain("Khan at night")
        await admin.api.bans.setNote({ id: report, note: " " })
        expect((await admin.api.bans.get({ id: report })).note).toBeNull()
        expect(await codeOf(admin.api.bans.setNote({ id: MISSING, note: "x" }))).toBe("NOT_FOUND")
        expect(await codeOf(admin.api.bans.setNote({ id: report, note: "x".repeat(2001) }))).toBe("BAD_REQUEST")
    })

    test("is closed to players", async () => {
        const asAdminApp = api.admin()
        for (const [k, v] of player.jar) asAdminApp.jar.set(k, v)
        expect(await codeOf(asAdminApp.api.bans.list({}))).toBe("UNAUTHORIZED")
        expect(await codeOf(asAdminApp.api.bans.get({ id: MISSING }))).toBe("UNAUTHORIZED")
        expect(await codeOf(asAdminApp.api.bans.setNote({ id: MISSING, note: "x" }))).toBe("UNAUTHORIZED")
    })
})
