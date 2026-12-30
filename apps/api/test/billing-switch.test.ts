import { afterAll, beforeAll, beforeEach, expect, test } from "vitest"
import { eq } from "drizzle-orm"
import { BILLING_NOT_LIVE, BILLING_NOT_READY } from "@gge/contracts"
import { appSettings, auditLog, isBillingLive, licences, users } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
beforeAll(async () => {
    api = await startApi({ PAYSTACK_SECRET_KEY: "sk_live_x" })
    admin = await api.signedInAdmin()
})
afterAll(() => api.close())
beforeEach(() => api.db.update(appSettings).set({ billingLive: false, licencePriceMinor: 849, licenceCurrency: "USD", trialDays: 7, licencePoints: 1, pointsRedeemCost: 8 }))

const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)
const turnOn = () => refusal(admin.api.billing.setLive({ live: true }))

test("billing can be turned on when the key, the price and the settings are valid", async () => {
    expect(await admin.api.billing.status()).toMatchObject({ billingLive: false, missing: [] })
    expect(await turnOn()).toBe("ok")
    expect(await isBillingLive(api.db)).toBe(true)
})

test.each([
    ["no price", { licencePriceMinor: null, licenceCurrency: null }, "price"],
    ["a price of 0", { licencePriceMinor: 0 }, "price"],
    ["a trial of 0 days", { trialDays: 0 }, "settings"],
    ["a free licence that costs 0 points", { pointsRedeemCost: 0 }, "settings"],
])("with %s, billing can't be turned on and stays off", async (_, change, missing) => {
    await api.db.update(appSettings).set(change)
    expect(await admin.api.billing.status()).toMatchObject({ missing: [missing] })
    expect(await turnOn()).toBe(`PRECONDITION_FAILED ${BILLING_NOT_READY}`)
    expect(await isBillingLive(api.db)).toBe(false)
})

test("billing can always be turned off", async () => {
    await api.db.update(appSettings).set({ billingLive: true, licencePriceMinor: null, licenceCurrency: null })
    expect(await admin.api.billing.setLive({ live: false })).toMatchObject({ billingLive: false, missing: ["price"] })
})

const idOf = async (username: string) => (await api.db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id
const addTo = (p: { api: Awaited<ReturnType<Api["player"]>>["api"] }, name: string) => p.api.accounts.create({ name, serverId: 26, password: "pw", externalEvent: false, plugins: {} })

test("billing covers players and not admins by default", async () => {
    await api.player("default")
    expect(await admin.api.users.get({ id: await idOf("default") })).toMatchObject({ billed: true })
    const adminId = (await api.db.select({ id: users.id }).from(users).where(eq(users.role, "admin")))[0]!.id
    expect(await admin.api.users.get({ id: adminId })).toMatchObject({ billed: false })
    await admin.api.users.setRole({ id: await idOf("default"), role: "admin" })
    expect(await admin.api.users.get({ id: await idOf("default") }), "the default follows the role").toMatchObject({ billed: false })
})

test("one user's billing can't be changed while billing is off for everyone", async () => {
    await api.player("early")
    expect(await refusal(admin.api.users.setBilling({ id: await idOf("early"), billed: false }))).toBe(`PRECONDITION_FAILED ${BILLING_NOT_LIVE}`)
})

test("a player whose billing is off runs by their bot limit and sees no licences; turning it on again keeps their bot running", async () => {
    await turnOn()
    const p = await api.player("exempt")
    const id = await idOf("exempt")
    await admin.api.users.setBilling({ id, billed: false })
    const account = await addTo(p, "Exempt1")
    expect(await p.api.billing.config()).toMatchObject({ billingLive: true, needsLicences: false, onlinePayments: false })
    expect(await refusal(p.api.billing.licences())).toBe(`FORBIDDEN ${BILLING_NOT_LIVE}`)
    expect(await p.api.accounts.list()).toMatchObject([{ id: account.id, entitled: true, licence: null }])
    expect(await p.api.auth.me()).toMatchObject({ accountLimit: 1 })
    expect(await p.api.alerts.list()).toMatchObject({ noLicence: null })
    expect(await refusal(p.api.accounts.setDesiredState({ ids: [account.id], state: "running" }))).toBe("ok")

    await admin.api.users.setBilling({ id, billed: true })
    expect(await p.api.billing.config()).toMatchObject({ needsLicences: true })
    expect(await p.api.accounts.list()).toMatchObject([{ entitled: true, licence: { waiting: true } }])
    const held = () => api.db.select().from(licences).where(eq(licences.holderId, id))
    const before = await held()
    await admin.api.users.setBilling({ id, billed: true })
    expect(await held(), "asking twice gives nothing more").toEqual(before)
    expect((await api.db.select().from(auditLog).where(eq(auditLog.action, "admin.user.billing"))).filter(row => row.targetId === id).map(row => (row.meta as { billed: boolean }).billed)).toEqual([false, true])
})

test("an admin whose billing is on needs licences like a player, and none of their bots stops when it is turned on", async () => {
    await turnOn()
    const p = await api.player("payingadmin")
    const id = await idOf("payingadmin")
    await api.db.update(users).set({ role: "admin" }).where(eq(users.id, id))
    await addTo(p, "PayA")
    await addTo(p, "PayB")
    await admin.api.users.setBilling({ id, billed: true })
    expect((await p.api.accounts.list()).map(a => a.entitled)).toEqual([true, true])
    await addTo(p, "PayC")
    expect((await p.api.accounts.list()).find(a => a.name === "PayC")).toMatchObject({ entitled: false, licence: null })
})

test("turning billing off turns it off for everyone and keeps each user's setting for when it is on again", async () => {
    await turnOn()
    const [off, on] = [await api.player("keptoff"), await api.player("kepton")]
    const [offId, onId] = [await idOf("keptoff"), await idOf("kepton")]
    await admin.api.users.setBilling({ id: offId, billed: false })
    await admin.api.billing.setLive({ live: false })
    for (const p of [off, on])
        expect(await p.api.billing.config()).toMatchObject({ billingLive: false, needsLicences: false })
    expect(await admin.api.users.get({ id: offId })).toMatchObject({ billed: false })
    expect(await admin.api.users.get({ id: onId })).toMatchObject({ billed: true })

    await turnOn()
    expect(await off.api.billing.config()).toMatchObject({ needsLicences: false })
    expect(await on.api.billing.config()).toMatchObject({ needsLicences: true })
    expect(await api.db.select().from(licences).where(eq(licences.holderId, offId)), "going live again gives nothing to a user billing doesn't cover").toEqual([])
})
