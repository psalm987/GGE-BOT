import { asc, eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest"
import { sealFor } from "@gge/crypto"
import { appSettings, gameAccounts, licences, notifications, recordSignIn, users } from "@gge/db"
import { cancelUnstarted, mintLicences, useLicence, withLicences } from "../src/services/licences.ts"
import { startApi, type Api } from "./harness.ts"

const DAY = 24 * 60 * 60 * 1000
const T0 = new Date("2031-06-01T12:00:00.000Z")
const day = (n: number) => new Date(T0.getTime() + n * DAY)
const iso = (n: number) => day(n).toISOString()

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())
beforeEach(() => api.db.update(appSettings).set({ billingLive: true }))

let made = 0
const newPlayer = async (over: { role?: "admin"; status?: "disabled" } = {}) =>
    (await api.db.insert(users).values({ username: `lapse${++made}`, passwordHash: "x", ...over }).returning())[0]!.id
/** An account the bot signed in to at T0. */
async function newAccount(ownerId: string, name = `Lapsed${++made}`) {
    const [account] = await api.db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: sealFor(api.keys.publicKey, "pw"), desiredState: "running" }).returning()
    await api.db.transaction(tx => recordSignIn(tx, ownerId, account!, T0))
    return account!
}
async function addTime(userId: string, accountId: string, days: number, at = T0, source: "purchase" | "trial" = "purchase") {
    const [licence] = await api.db.transaction(tx => mintLicences(tx, { holderId: userId, source, days }))
    await useLicence(api.db, userId, { licenceId: licence!.id, accountId }, at)
    return licence!.id
}
/** A player with one account whose licences run one after another from T0. */
async function playerWith(lengths: number[], over: Parameters<typeof newPlayer>[0] = {}) {
    const id = await newPlayer(over)
    const account = await newAccount(id)
    for (const days of lengths)
        await addTime(id, account.id, days)
    return { id, account }
}
const noticesOf = async (userId: string) => (await api.db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(asc(notifications.id)))
    .filter(n => n.kind !== "trial_started").map(n => ({ kind: n.kind, data: n.data }))
const sweep = (at: Date) => api.licenceTick(at)
const expiring = (daysLeft: number, ...accounts: [name: string, end: number][]) =>
    ({ kind: "plan_expiring", data: { endsAt: iso(accounts[0]![1]), daysLeft, accounts: accounts.map(([name, end]) => ({ name, endsAt: iso(end) })) } })
const expired = (...accounts: [name: string, end: number][]) =>
    ({ kind: "plan_expired", data: { endedAt: iso(accounts.at(-1)![1]), accounts: accounts.map(([name, end]) => ({ name, endsAt: iso(end) })) } })

test("while billing is off, nobody is told anything", async () => {
    const { id } = await playerWith([28])
    await api.db.update(appSettings).set({ billingLive: false })
    for (const at of [day(22), day(27.5), day(28.1)])
        await sweep(at)
    expect(await noticesOf(id)).toEqual([])
})

test("28 days on an account are reminded 7 days and 1 day before they end, and their end is told, once each", async () => {
    const { id, account: { name } } = await playerWith([28])
    await sweep(day(20.9))
    expect(await noticesOf(id), "7.1 days left").toEqual([])
    for (const at of [21.5, 22, 27.2, 27.9, 28.01, 28.5])
        await sweep(day(at))
    expect(await noticesOf(id)).toEqual([expiring(7, [name, 28]), expiring(1, [name, 28]), expired([name, 28])])
})

test("first seen a few hours before the end, only the 1-day reminder goes out", async () => {
    const { id, account: { name } } = await playerWith([28])
    await sweep(day(27.8))
    expect(await noticesOf(id)).toEqual([expiring(1, [name, 28])])
})

test("7 days aren't told on their first day that they end in 7 days, but are the day before", async () => {
    const id = await newPlayer()
    const { id: accountId, name } = await newAccount(id)
    await addTime(id, accountId, 7, T0, "trial")
    await sweep(new Date(T0.getTime() + 5 * 60_000))
    await sweep(day(3))
    expect(await noticesOf(id)).toEqual([])
    await sweep(day(6.5))
    expect(await noticesOf(id)).toEqual([expiring(1, [name, 7])])
})

test("accounts licensed together are in one message, even when they started minutes apart", async () => {
    const id = await newPlayer()
    const accounts = [await newAccount(id), await newAccount(id), await newAccount(id)]
    const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
    await addTime(id, accounts[0]!.id, 28)
    await addTime(id, accounts[1]!.id, 28, at(20))
    await addTime(id, accounts[2]!.id, 28, day(3))
    await sweep(day(21.001))
    await sweep(day(21.1))
    const sent = await noticesOf(id)
    expect(sent.map(n => (n.data as { accounts: { name: string }[] }).accounts.map(a => a.name))).toEqual([[accounts[0]!.name, accounts[1]!.name]])
})

test("queued time moves the reminders to the new end", async () => {
    const { id, account } = await playerWith([28])
    await sweep(day(21.5))
    await addTime(id, account.id, 28, day(22))
    await sweep(day(27.9))
    expect(await noticesOf(id), "the old end passes unremarked").toHaveLength(1)
    for (const at of [49.5, 55.5, 56.1])
        await sweep(day(at))
    expect((await noticesOf(id)).slice(1)).toEqual([expiring(7, [account.name, 56]), expiring(1, [account.name, 56]), expired([account.name, 56])])
})

test("a queued licence cancelled after a reminder leaves the first end, which is reminded", async () => {
    const { id, account } = await playerWith([28])
    const queued = await addTime(id, account.id, 28, day(1))
    await api.db.transaction(tx => withLicences(tx, eq(licences.id, queued), [], (tx, rows) => cancelUnstarted(tx, rows, day(20))))
    await sweep(day(21.5))
    expect(await noticesOf(id)).toEqual([expiring(7, [account.name, 28])])
})

test("an account renewed after it ended is announced again when the new time ends", async () => {
    const { id, account } = await playerWith([28])
    await sweep(day(28.1))
    await addTime(id, account.id, 28, day(30))
    await sweep(day(58.1))
    expect(await noticesOf(id)).toEqual([expired([account.name, 28]), expired([account.name, 58])])
})

test("time that ended over a week ago isn't announced, nor time on an account that was removed", async () => {
    const old = await playerWith([28])
    await sweep(day(36.5))
    const removed = await playerWith([28])
    await api.db.delete(gameAccounts).where(eq(gameAccounts.id, removed.account.id))
    await sweep(day(27.5))
    expect([...await noticesOf(old.id), ...await noticesOf(removed.id)].filter(n => n.kind === "plan_expired")).toEqual([])
    expect(await noticesOf(removed.id)).toEqual([])
})

test("an admin and a disabled player are told nothing", async () => {
    const [player, admin, disabled] = [await playerWith([28]), await playerWith([28], { role: "admin" }), await playerWith([28], { status: "disabled" })]
    await sweep(day(27.5))
    expect(await noticesOf(player.id)).toHaveLength(1)
    expect([...await noticesOf(admin.id), ...await noticesOf(disabled.id)]).toEqual([])
})

test("sweeps at once send one set of notifications", async () => {
    const players = [await playerWith([28]), await playerWith([28]), await playerWith([28])]
    await Promise.all([sweep(day(21.5)), sweep(day(21.5)), sweep(day(21.5))])
    for (const { id } of players)
        expect(await noticesOf(id)).toHaveLength(1)
})

test("sweeping changes no account: the runner stops the bot at the end and starts it again when time is added", async () => {
    const { id, account } = await playerWith([28])
    await sweep(day(28.1))
    expect((await noticesOf(id)).map(n => n.kind)).toContain("plan_expired")
    expect((await api.db.select().from(gameAccounts).where(eq(gameAccounts.id, account.id)))[0]).toEqual(account)
})
