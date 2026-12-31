import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from "vitest"
import { BanSnapshot } from "@gge/contracts"
import { banReports, botLogs, botRuns, createDb, gameAccounts, pluginSettings, proxies, servers, users, type Db } from "@gge/db"
import { createStore, type BanFacts, type Store } from "../src/store.ts"

const HOUR = 60 * 60_000
let db: Db
let store: Store
let ownerId: string
let accountId: string
let now: number

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
})
afterAll(() => db.$pool.end())
beforeEach(async () => {
    const name = `ban-${randomUUID()}`
    const [owner] = await db.insert(users).values({ username: name, passwordHash: "x" }).returning()
    ownerId = owner!.id
    const [account] = await db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: Buffer.from("x") }).returning()
    accountId = account!.id
    now = Date.now()
    // Long enough that nothing is written until recordBan flushes.
    store = createStore(db, { flushMs: 60_000 })
})
afterEach(() => db.delete(users).where(eq(users.id, ownerId)))

const hoursAgo = (hours: number) => new Date(now - hours * HOUR)
type RunTimes = { started: number; ended?: number; loggedIn?: boolean; endReason?: string }
async function addRun({ started, ended, loggedIn = true, endReason = "error" }: RunTimes) {
    const [run] = await db.insert(botRuns).values({
        accountId, startedAt: hoursAgo(started), loggedInAt: loggedIn ? hoursAgo(started) : null,
        ...(ended !== undefined && { endedAt: hoursAgo(ended), endReason }),
    }).returning()
    return run!.id
}
const facts = (more: Partial<BanFacts> = {}): BanFacts => ({
    runId: undefined, reason: "IS_BANNED", bannedUntil: new Date("2030-01-01T00:00:00Z"), detectedAt: new Date(now),
    plugins: { attackKhan: { state: true, filename: "plugins/attack/attackKhan", eventOnly: 72, horse: "2" } },
    proxyId: undefined, humanize: { login_sequence: true }, runnerVersion: "1.2.3", ...more,
})
const reports = () => db.select().from(banReports).where(eq(banReports.accountId, accountId))

test("a ban found hours after the bot last played keeps the time around that play", async () => {
    await addRun({ started: 60, ended: 40 })
    const long = await addRun({ started: 35, ended: 5 })
    const found = await addRun({ started: 0, loggedIn: false })
    const refuse = (hours: number, error: string) => store.noteRefusal(accountId, { plugin: "attackKhan", command: "cra", error, at: now - hours * HOUR })
    refuse(6, "LORD_IS_USED")
    refuse(50, "COOLING_DOWN")
    store.log(accountId, 2, ["[", "bot", "] ", "IS_BANNED"], "IS_BANNED")

    await store.recordBan(accountId, facts({ runId: found }))

    const [report] = await reports()
    expect(report).toMatchObject({ runId: found, detectedAt: new Date(now), lastPlayedAt: hoursAgo(5), bannedUntil: new Date("2030-01-01T00:00:00Z"), note: null })
    const snapshot = BanSnapshot.parse(report!.snapshot)
    expect(snapshot).toMatchObject({ version: 1, reason: "IS_BANNED", runnerVersion: "1.2.3", humanize: { login_sequence: true }, proxy: null })
    expect(snapshot.plugins, "the runner's own fields are left out").toEqual({ attackKhan: { horse: "2" } })
    expect(snapshot.runs.map(run => [run.id, run.endedAt])).toEqual([[long, hoursAgo(5).toISOString()], [found, null]])
    expect(snapshot.problems.map(problem => problem.error)).toEqual(["LORD_IS_USED"])
    expect(snapshot.logs, "a line still waiting to be written is included").toMatchObject([{ message: "IS_BANNED", parts: ["[", "bot", "] ", "IS_BANNED"] }])
})

test("the report keeps every setting, and stays when the account is removed", async () => {
    const schedule = { timezone: "UTC", windows: [] }
    await db.update(gameAccounts).set({ schedule }).where(eq(gameAccounts.id, accountId))
    await db.insert(pluginSettings).values([
        { accountId, pluginKey: "attackKhan", enabled: true, options: { horse: "2" } }, { accountId, pluginKey: "feast", enabled: false, options: { min: "5" } },
    ])
    store.log(accountId, 0, ["last line"], "last line")
    await store.recordBan(accountId, facts())
    await db.delete(gameAccounts).where(eq(gameAccounts.id, accountId))

    const [report] = await reports()
    expect(report).toMatchObject({ ownerId, serverId: 26, accountName: expect.stringMatching(/^ban-/) })
    expect(BanSnapshot.parse(report!.snapshot)).toMatchObject({
        plugins: { attackKhan: { horse: "2" } }, offPlugins: { feast: { min: "5" } }, schedule, externalEvent: false, logs: [{ message: "last line" }],
    })
})

test("a ban with no known last play still saves the day before it was found", async () => {
    const unknown = await addRun({ started: 3, ended: 2, loggedIn: false })
    const found = await addRun({ started: 0, loggedIn: false })
    store.noteRefusal(accountId, { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", at: now - 2 * HOUR })

    await store.recordBan(accountId, facts({ runId: found }))

    const [report] = await reports()
    expect(report!.lastPlayedAt).toBeNull()
    expect(report!.snapshot.runs.map(run => run.id)).toEqual([unknown, found])
    expect(report!.snapshot.problems).toHaveLength(1)
})

test("a run the runner lost ended with its last log line, not when the runner came back", async () => {
    await addRun({ started: 10, ended: 2, endReason: "runner_lost" })
    await db.insert(botLogs).values([{ accountId, level: 0, message: "last sign of life", ts: hoursAgo(7) }, { accountId, level: 0, message: "a later run", ts: hoursAgo(1) }])

    await store.recordBan(accountId, facts())

    expect((await reports())[0]!.lastPlayedAt).toEqual(hoursAgo(7))
})

test("the proxy is named without its URL", async () => {
    const [proxy] = await db.insert(proxies).values({ label: `p-${randomUUID()}`, urlSealed: Buffer.from("sealed"), hostHint: "http://proxy.test:8080" }).returning()
    try {
        await store.recordBan(accountId, facts({ proxyId: proxy!.id }))
        expect((await reports())[0]!.snapshot.proxy).toEqual({ id: proxy!.id, label: proxy!.label, hostHint: "http://proxy.test:8080" })
    } finally {
        await db.delete(proxies).where(eq(proxies.id, proxy!.id))
    }
})

test("the same run's ban is saved once, and a deleted account's not at all", async () => {
    const found = await addRun({ started: 0, loggedIn: false })
    await store.closeRun(found, "banned", "IS_BANNED")
    await store.recordBan(accountId, facts({ runId: found }))
    await store.recordBan(accountId, facts({ runId: found }))
    expect(await reports()).toHaveLength(1)
    expect((await reports())[0]!.snapshot.runs, "saved as open even when it was closed first").toMatchObject([{ id: found, endedAt: null, endReason: null }])

    await expect(store.recordBan(randomUUID(), facts())).resolves.toBeUndefined()
})
