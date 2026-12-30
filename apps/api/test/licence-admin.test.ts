import { asc, eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { userChannel } from "@gge/contracts"
import { appSettings, auditLog, centrifugoOutbox, gameAccounts, gameLoginHash, licences, recordSignIn, users } from "@gge/db"
import { sealFor } from "@gge/crypto"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
})
afterAll(() => api.close())
beforeEach(() => api.db.update(appSettings).set({ billingLive: true }))

const DAY = 24 * 60 * 60 * 1000
const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => e.data?.code ?? e.code)
const trail = (targetId: string) => api.db.select({ action: auditLog.action, meta: auditLog.meta }).from(auditLog).where(eq(auditLog.targetId, targetId)).orderBy(asc(auditLog.id))
const alertEvents = (userId: string) => api.db.select().from(centrifugoOutbox)
    .where(sql`${centrifugoOutbox.payload}->>'channel' = ${userChannel(userId)} and ${centrifugoOutbox.payload}->'data'->>'kind' = 'alerts'`)

async function player() {
    const username = `p${Math.random().toString(36).slice(2, 10)}`
    const p = await api.player(username)
    const [user] = await api.db.select({ id: users.id }).from(users).where(eq(users.username, username))
    return { ...p, id: user!.id, username }
}

const addAccount = async (ownerId: string) => (await api.db.insert(gameAccounts).values({
    ownerId, name: `acc${Math.random().toString(36).slice(2, 10)}`, serverId: 26, passwordSealed: sealFor(api.keys.publicKey, "pw"),
}).returning())[0]!
const licencesFor = async (userId: string) => (await admin.api.billing.userLicences({ userId })).licences

describe("giving, cancelling and ending licences", () => {
    test("given licences are unused, keep the note, and are audited and announced", async () => {
        const p = await player()
        await admin.api.billing.giveLicences({ userId: p.id, count: 2, days: 7, note: "sorry for the outage" })
        expect(await licencesFor(p.id)).toMatchObject(Array(2).fill({ source: "admin", state: "unused", days: 7, code: null, holder: p.username, account: null, grantedBy: "boss", note: "sorry for the outage" }))
        expect(await trail(p.id)).toMatchObject([{ action: "admin.billing.give_licences", meta: { count: 2, days: 7 } }])
        expect(await alertEvents(p.id)).toHaveLength(1)
        expect(await refusal(admin.api.billing.giveLicences({ userId: crypto.randomUUID(), count: 1, days: 1, note: "nobody" }))).toBe("USER_NOT_FOUND")
    })

    test("one whose time hasn't started can be cancelled, a running one only ended, and the next then starts", async () => {
        const p = await player()
        const account = await addAccount(p.id)
        await admin.api.billing.giveLicences({ userId: p.id, count: 3, days: 28, note: "three of them" })
        const ids = (await licencesFor(p.id)).map(l => l.id)
        await api.db.transaction(tx => recordSignIn(tx, p.id, account))
        await p.api.billing.useLicence({ licenceId: ids[0]!, accountId: account.id })
        await p.api.billing.useLicence({ licenceId: ids[1]!, accountId: account.id })

        expect(await refusal(admin.api.billing.cancelLicence({ licenceId: ids[0]! }))).toBe("LICENCE_STARTED")
        expect(await refusal(admin.api.billing.endLicence({ licenceId: ids[1]! }))).toBe("LICENCE_NOT_RUNNING")
        await admin.api.billing.cancelLicence({ licenceId: ids[2]! })
        await admin.api.billing.endLicence({ licenceId: ids[0]! })
        const state = new Map((await licencesFor(p.id)).map(l => [l.id, [l.state, l.account]]))
        expect(ids.map(id => state.get(id))).toEqual([["ended", account.name], ["running", account.name], ["cancelled", null]])

        await admin.api.billing.endLicence({ licenceId: ids[1]! })
        expect((await p.api.accounts.list())[0]).toMatchObject({ entitled: false, licence: null })
        expect((await trail(ids[0]!)).map(e => e.action)).toEqual(["billing.licence.use", "admin.billing.end_licence"])
        expect((await trail(ids[2]!)).map(e => e.action)).toEqual(["admin.billing.cancel_licence"])
    })
})

test("a player's page has their licences, bought ones included, and points with who changed them", async () => {
    const [p, friend] = [await player(), await player()]
    const { licences: [given] } = await admin.api.billing.recordPurchase({ userId: p.id, quantity: 5 })
    await friend.api.billing.redeemCode({ code: given!.code!, accountId: (await addAccount(friend.id)).id })
    await admin.api.billing.adjustPoints({ userId: p.id, delta: 2, note: "goodwill" })

    const { licences: held, points } = await admin.api.billing.userLicences({ userId: p.id })
    expect(held).toHaveLength(5)
    expect(held.find(l => l.id === given!.id)).toMatchObject({ state: "waiting", holder: friend.username })
    expect(points).toMatchObject({ balance: 7, history: [{ delta: 2, reason: "admin", note: "goodwill", createdBy: "boss" }, { delta: 5, reason: "purchase" }] })
    expect(await refusal(admin.api.billing.userLicences({ userId: crypto.randomUUID() }))).toBe("USER_NOT_FOUND")
})

test("the players list shows how many accounts have time and when the first runs out, and filters on it", async () => {
    const [trial, ending, later, none] = [await player(), await player(), await player(), await player()]
    const on = async (userId: string, source: "trial" | "admin", ...ends: number[]) => {
        const accountHash = gameLoginHash(await addAccount(userId))
        let startsAt = new Date(Date.now() - DAY)
        for (const end of ends) {
            const endsAt = new Date(Date.now() + end * DAY)
            await api.db.insert(licences).values({ holderId: userId, usedBy: userId, usedAt: startsAt, accountHash, source, days: 28, startsAt, endsAt })
            startsAt = endsAt
        }
    }
    await on(trial.id, "trial", 20)
    await on(ending.id, "admin", 3)
    await on(ending.id, "admin", 20)
    // Its first licence ends soon, but the account's time doesn't.
    await on(later.id, "admin", 3, 31)

    const usernames = async (licence: "trial" | "expiring" | "none") => (await admin.api.users.list({ licence, limit: 200, offset: 0 })).items.map(u => u.username)
    expect(await usernames("trial")).toEqual([trial.username])
    expect(await usernames("expiring")).toEqual([ending.username])
    expect(await usernames("none")).toContain(none.username)
    expect(await usernames("none")).not.toContain(later.username)
    expect(await usernames("none")).not.toContain("boss")

    const licensed = async (id: string) => (await admin.api.users.get({ id })).licensed
    expect(await licensed(trial.id)).toMatchObject({ accounts: 1, onTrial: true })
    expect(await licensed(later.id)).toMatchObject({ accounts: 1, onTrial: false })
    const two = (await licensed(ending.id))!
    expect(two.accounts).toBe(2)
    expect(Math.round((two.nextEnd!.getTime() - Date.now()) / DAY)).toBe(3)
    expect(await licensed(none.id)).toBeNull()
})

test("billing.config says whether billing is live", async () => {
    const p = await player()
    expect((await p.api.billing.config()).billingLive).toBe(true)
    await api.db.update(appSettings).set({ billingLive: false })
    expect((await p.api.billing.config()).billingLive).toBe(false)
})
