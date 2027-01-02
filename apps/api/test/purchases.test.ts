import { randomUUID } from "node:crypto"
import { asc, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { BILLING_NOT_LIVE, CODE_INVALID, CODE_REVOKED, CODE_USED } from "@gge/contracts"
import { appSettings, auditLog, licences, notifications, pointsLedger, purchases, recordSignIn, users } from "@gge/db"
import { pointsBalance } from "../src/services/points.ts"
import { fulfil } from "../src/services/purchases.ts"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
    await setBilling(true)
})
afterAll(() => api.close())

const setBilling = (billingLive: boolean) => api.db.update(appSettings).set({ billingLive })
const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)
const ledgerOf = (userId: string) => api.db.select().from(pointsLedger).where(eq(pointsLedger.userId, userId)).orderBy(asc(pointsLedger.id))
const licencesOf = (purchaseId: string) => api.db.select().from(licences).where(eq(licences.purchaseId, purchaseId))
const noticesOf = async (userId: string) => (await api.db.select().from(notifications).where(eq(notifications.userId, userId)))
    .map(n => ({ kind: n.kind, data: n.data, accountId: n.accountId }))
const audited = async (action: string, targetId: string) =>
    (await api.db.select().from(auditLog).where(eq(auditLog.targetId, targetId))).filter(entry => entry.action === action)

async function player() {
    const username = `p${Math.random().toString(36).slice(2, 10)}`
    const p = await api.player(username)
    const [user] = await api.db.select({ id: users.id }).from(users).where(eq(users.username, username))
    return { ...p, id: user!.id, username }
}
const buy = (userId: string, quantity = 1) => admin.api.billing.recordPurchase({ userId, quantity })
const addAccount = async (p: Awaited<ReturnType<typeof player>>) =>
    (await p.api.accounts.create({ name: `acc${Math.random().toString(36).slice(2, 8)}`, serverId: 26, password: "pw", externalEvent: false, plugins: {} })).id

describe("a manual purchase", () => {
    test("gives the buyer that many unused licences, each with its own code, and a point for each", async () => {
        const p = await player()
        const purchase = await admin.api.billing.recordPurchase({ userId: p.id, quantity: 5, amountMinor: 4245, currency: "USD", note: "paid by MoMo" })
        expect(purchase).toMatchObject({
            buyer: p.username, quantity: 5, days: 28, points: 5, amountMinor: 4245, currency: "USD",
            provider: "manual", status: "paid", recordedBy: "boss", note: "paid by MoMo", paidAt: expect.any(Date), fulfilledAt: expect.any(Date),
        })
        expect(purchase.licences).toHaveLength(5)
        expect(new Set(purchase.licences.map(l => l.code)).size).toBe(5)
        for (const licence of purchase.licences) {
            expect(licence).toMatchObject({ purchaseId: purchase.id, source: "purchase", state: "unused", days: 28, holder: p.username, account: null })
            expect(licence.code).toMatch(/^GGE(-[0-9A-HJKMNP-TV-Z]{4}){3}$/)
        }
        expect((await p.api.billing.licences()).map(l => l.code).toSorted()).toEqual(purchase.licences.map(l => l.code).toSorted())
        expect(await ledgerOf(p.id)).toMatchObject([{ delta: 5, reason: "purchase", purchaseId: purchase.id }])
        expect(await audited("admin.billing.record_purchase", purchase.id)).toMatchObject([{ meta: { userId: p.id, quantity: 5 } }])
        expect(await p.api.billing.myPurchases()).toMatchObject([{ id: purchase.id, quantity: 5, status: "paid", points: 5 }])
    })

    test("needs a real user, 1 to 50 licences, and an amount with its currency", async () => {
        const p = await player()
        expect(await refusal(buy(randomUUID()))).toBe("NOT_FOUND USER_NOT_FOUND")
        expect(await refusal(buy(p.id, 0))).toBe("BAD_REQUEST undefined")
        expect(await refusal(buy(p.id, 51))).toBe("BAD_REQUEST undefined")
        expect(await refusal(admin.api.billing.recordPurchase({ userId: p.id, quantity: 1, amountMinor: 100 }))).toBe("BAD_REQUEST undefined")
        expect(await api.db.select().from(purchases).where(eq(purchases.buyerId, p.id))).toEqual([])
    })

    test("the list filters by buyer and status and pages by date", async () => {
        const p = await player()
        const first = await buy(p.id)
        const second = await buy(p.id, 5)
        await admin.api.billing.markRefunded({ purchaseId: first.id })
        expect((await admin.api.billing.purchases({ userId: p.id })).map(x => x.id)).toEqual([second.id, first.id])
        expect((await admin.api.billing.purchases({ userId: p.id, status: "refunded" })).map(x => x.id)).toEqual([first.id])
        expect((await admin.api.billing.purchases({ userId: p.id, before: second.createdAt })).map(x => x.id)).toEqual([first.id])
        expect((await admin.api.billing.purchases({ userId: p.id, limit: 1 })).map(x => x.id)).toEqual([second.id])
    })
})

describe("fulfil", () => {
    const insert = async (buyerId: string, over: Partial<typeof purchases.$inferInsert> = {}) =>
        (await api.db.insert(purchases).values({ buyerId, seats: 5, days: 28, points: 5, provider: "paystack", providerRef: `gge_${randomUUID()}`, status: "paid", paidAt: new Date(), ...over }).returning())[0]!.id
    const run = (purchaseId: string) => api.db.transaction(tx => fulfil(tx, purchaseId))

    test("run again and at the same moment, a purchase is delivered once", async () => {
        const p = await player()
        const id = await insert(p.id)
        const results = await Promise.all(Array.from({ length: 4 }, () => run(id)))
        expect(results.filter(Boolean)).toHaveLength(1)
        expect(await run(id)).toBe(false)
        expect(await licencesOf(id)).toHaveLength(5)
        expect(await ledgerOf(p.id)).toMatchObject([{ delta: 5, reason: "purchase" }])
        expect(await noticesOf(p.id)).toEqual([{ kind: "purchase_completed", data: { seats: 5, points: 5 }, accountId: null }])
    })

    test("a purchase that isn't paid delivers nothing", async () => {
        const p = await player()
        const id = await insert(p.id, { status: "pending", paidAt: null })
        await expect(run(id)).rejects.toThrow(/pending/)
        expect(await licencesOf(id)).toEqual([])
        expect(await pointsBalance(api.db, p.id)).toBe(0)
        expect(await noticesOf(p.id)).toEqual([])
    })

    test("the ledger takes one purchase row per purchase", async () => {
        const p = await player()
        const { id: purchaseId } = await buy(p.id)
        await expect(api.db.insert(pointsLedger).values({ userId: p.id, delta: 1, reason: "purchase", purchaseId })).rejects.toMatchObject({ cause: { code: "23505" } })
    })
})

describe("using a code", () => {
    test("puts the licence on the friend's account, and earns the friend nothing", async () => {
        const [buyer, friend] = [await player(), await player()]
        const { licences: [bought] } = await buy(buyer.id)
        const accountId = await addAccount(friend)
        await friend.api.billing.redeemCode({ code: bought!.code!, accountId })
        expect(await friend.api.billing.licences()).toMatchObject([{ id: bought!.id, state: "waiting", accountId }])
        expect((await buyer.api.billing.licences())[0]).toMatchObject({ id: bought!.id, usable: false, givenTo: friend.username })
        expect(await pointsBalance(api.db, friend.id)).toBe(0)
        expect((await friend.api.accounts.list())[0]).toMatchObject({ entitled: true, licence: { waiting: true } })
    })

    test("typed in lower case with spaces and look-alike letters, it is accepted", async () => {
        const buyer = await player()
        const { licences: bought } = await buy(buyer.id, 5)
        const typed = (code: string) => code.toLowerCase().replace("gge-", "gge ").replace("-", " ").replace(/0/g, "o").replace(/1/, "i").replace(/1/g, "L")
        for (const { code } of bought)
            expect(await refusal(buyer.api.billing.redeemCode({ code: typed(code!), accountId: await addAccount(buyer) })), typed(code!)).toBe("ok")
    })

    test("an unknown, a used and a cancelled code are each refused in plain English", async () => {
        const [buyer, friend] = [await player(), await player()]
        const { licences: [used, cancelled] } = await buy(buyer.id, 2)
        const accountId = await addAccount(friend)
        const enter = (code: string) => friend.api.billing.redeemCode({ code, accountId })
        expect(await enter("GGE-0000-0000-0000").catch((e: unknown) => e))
            .toMatchObject({ code: "NOT_FOUND", message: "That code isn't valid. Check it and try again.", data: { code: CODE_INVALID, params: {} } })
        expect(await refusal(enter("not a code"))).toBe(`NOT_FOUND ${CODE_INVALID}`)
        await buyer.api.billing.useLicence({ licenceId: used!.id, accountId: await addAccount(buyer) })
        expect(await refusal(enter(used!.code!))).toBe(`CONFLICT ${CODE_USED}`)
        await admin.api.billing.cancelLicence({ licenceId: cancelled!.id })
        expect(await refusal(enter(cancelled!.code!))).toBe(`CONFLICT ${CODE_REVOKED}`)
        expect(await friend.api.billing.licences()).toEqual([])
    })

    test("wrong guesses run out, and right codes don't count", async () => {
        const [buyer, guesser] = [await player(), await player()]
        const { licences: bought } = await buy(buyer.id, 11)
        for (const { code } of bought)
            expect(await refusal(buyer.api.billing.redeemCode({ code: code!, accountId: await addAccount(buyer) }))).toBe("ok")
        const accountId = await addAccount(guesser)
        const guess = () => refusal(guesser.api.billing.redeemCode({ code: "GGE-0000-0000-0000", accountId }))
        for (let i = 0; i < 10; i++)
            expect(await guess()).toBe(`NOT_FOUND ${CODE_INVALID}`)
        expect(await guess()).toBe("TOO_MANY_REQUESTS TOO_MANY_ATTEMPTS")
    })
})

describe("a refund", () => {
    test("cancels the licences whose time hasn't started, keeps the running one, and takes the points back once", async () => {
        const [buyer, friend] = [await player(), await player()]
        const purchase = await buy(buyer.id, 4)
        const [running, waiting, spare] = purchase.licences
        const accountId = await addAccount(friend)
        await friend.api.billing.redeemCode({ code: running!.code!, accountId })
        const { name, serverId } = (await friend.api.accounts.list())[0]!
        await api.db.transaction(tx => recordSignIn(tx, friend.id, { name, serverId }))
        await buyer.api.billing.useLicence({ licenceId: waiting!.id, accountId: await addAccount(buyer) })
        await admin.api.billing.adjustPoints({ userId: buyer.id, delta: -2, note: "spent elsewhere" })

        const refunded = await admin.api.billing.markRefunded({ purchaseId: purchase.id })
        expect(refunded.status).toBe("refunded")
        expect(refunded.licences.map(l => l.state).toSorted()).toEqual(["cancelled", "cancelled", "cancelled", "running"])
        expect(await pointsBalance(api.db, buyer.id)).toBe(-2)
        expect(await refusal(friend.api.billing.redeemCode({ code: spare!.code!, accountId }))).toBe(`CONFLICT ${CODE_REVOKED}`)
        expect((await friend.api.accounts.list())[0]!.entitled).toBe(true)
        expect((await buyer.api.accounts.list())[0]!.entitled).toBe(false)

        expect((await admin.api.billing.markRefunded({ purchaseId: purchase.id })).status).toBe("refunded")
        expect(await pointsBalance(api.db, buyer.id)).toBe(-2)
        expect((await ledgerOf(buyer.id)).filter(row => row.reason === "refund")).toMatchObject([{ delta: -4, purchaseId: purchase.id }])
        expect(await audited("admin.billing.refund", purchase.id)).toMatchObject([{ meta: { licencesCancelled: 3, pointsTakenBack: 4 } }])
        expect(await refusal(admin.api.billing.markRefunded({ purchaseId: randomUUID() }))).toBe("NOT_FOUND PURCHASE_NOT_FOUND")
    })

    test("while a friend enters one of its codes, or renames the account it waits on, always goes through and wins", async () => {
        const [buyer, friend] = [await player(), await player()]
        const { id: accountId } = await friend.api.accounts.create({ name: "Racing0", serverId: 26, password: "pw", externalEvent: false, plugins: {} })
        for (let round = 1; round <= 12; round++) {
            const purchase = await buy(buyer.id)
            const enter = () => friend.api.billing.redeemCode({ code: purchase.licences[0]!.code!, accountId })
            // Odd rounds race the code, even ones a licence already waiting on the account.
            if (round % 2 === 0)
                await enter()
            const [raced] = await Promise.all([
                refusal(round % 2 ? enter() : friend.api.accounts.update({ id: accountId, name: `Racing${round}` })),
                admin.api.billing.markRefunded({ purchaseId: purchase.id }),
            ])
            expect(["ok", `CONFLICT ${CODE_REVOKED}`], `round ${round}`).toContain(raced)
            expect((await licencesOf(purchase.id))[0]!.revokedAt).not.toBeNull()
            expect((await friend.api.accounts.list())[0]!.entitled).toBe(false)
        }
    })
})

describe("while billing is off", () => {
    beforeAll(() => setBilling(false))
    afterAll(() => setBilling(true))

    test("an admin still records purchases, and players reach none of it", async () => {
        const p = await player()
        const { id, licences: [bought] } = await buy(p.id, 5)
        const accountId = await addAccount(p)
        const refusals = await Promise.all([
            p.api.billing.redeemCode({ code: bought!.code!, accountId }), p.api.billing.useLicence({ licenceId: bought!.id, accountId }),
            p.api.billing.licences(), p.api.billing.myPurchases(),
        ].map(refusal))
        expect(refusals).toEqual(Array(4).fill(`FORBIDDEN ${BILLING_NOT_LIVE}`))
        expect((await licencesOf(id)).every(l => l.usedAt === null)).toBe(true)
    })

    test("an unverified player is refused before anything else", async () => {
        const p = await api.signup()
        expect(await refusal(p.api.billing.redeemCode({ code: "GGE-0000-0000-0000", accountId: randomUUID() }))).toBe("FORBIDDEN EMAIL_VERIFY_REQUIRED")
    })
})
