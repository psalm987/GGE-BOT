import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { NO_LICENCE, PLAN_LIMIT, TRIAL_GAME_ACCOUNT_USED } from "@gge/contracts"
import { appSettings, auditLog, gameAccounts, licences, notifications, recordSignIn, trialGameAccounts, users } from "@gge/db"
import { sealFor } from "@gge/crypto"
import { PASSWORD, startApi, type Api } from "./harness.ts"

const DAY = 24 * 60 * 60 * 1000
const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)

describe("with a Paystack key", () => {
    let api: Api
    let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
    beforeAll(async () => {
        api = await startApi({ PAYSTACK_SECRET_KEY: "sk_test_x" })
        admin = await api.signedInAdmin()
    })
    afterAll(() => api.close())

    const setBilling = (billingLive: boolean) => api.db.update(appSettings).set({ billingLive })
    const idOf = async (username: string) => (await api.db.select({ id: users.id }).from(users).where(eq(users.username, username)))[0]!.id
    const licencesOf = (userId: string) => api.db.select().from(licences).where(eq(licences.holderId, userId)).orderBy(licences.createdAt)
    const noticesOf = async (userId: string) => (await api.db.select().from(notifications).where(eq(notifications.userId, userId)))
        .map(n => ({ kind: n.kind, data: n.data, accountId: n.accountId }))
    const audited = async (action: string) => (await api.db.select().from(auditLog).where(eq(auditLog.action, action))).at(-1)
    const newAccount = (name = `acc${Math.random().toString(36).slice(2, 8)}`) => ({ name, serverId: 26, password: "pw", externalEvent: false, plugins: {} })
    const seedAccount = async (ownerId: string, name: string, over: { desiredState?: "running"; externalEvent?: boolean } = {}) =>
        (await api.db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: sealFor(api.keys.publicKey, "pw"), ...over }).returning())[0]!.id
    const start = (p: Awaited<ReturnType<Api["player"]>>, ids: string[]) => refusal(p.api.accounts.setDesiredState({ ids, state: "running" }))

    /** A player who confirms their email through the emailed link, as a real one does. */
    async function verifiedByLink(username: string) {
        const p = await api.signup(username)
        await p.api.auth.verifyEmail({ token: api.lastToken(p.email)! })
        return { ...p, id: await idOf(username) }
    }

    describe("while billing is off", () => {
        test("confirming an email grants no trial", async () => {
            const p = await verifiedByLink("freebie")
            expect(await licencesOf(p.id)).toEqual([])
        })

        test("no game account is recorded when one starts", async () => {
            const p = await api.player("offstart")
            const { id } = await p.api.accounts.create(newAccount())
            expect(await start(p, [id])).toBe("ok")
            expect(await api.db.select().from(trialGameAccounts)).toEqual([])
        })
    })

    describe("going live", () => {
        afterAll(() => setBilling(false))

        const signIn = (userId: string, name: string) => api.db.transaction(tx => recordSignIn(tx, userId, { serverId: 26, name }))
        const statesOf = async (p: Awaited<ReturnType<Api["player"]>>) => (await p.api.accounts.list()).map(a => ({ id: a.id, entitled: a.entitled, desiredState: a.desiredState }))
        beforeAll(() => api.db.update(appSettings).set({ licencePriceMinor: 849, licenceCurrency: "USD" }))
        const goLive = () => admin.api.billing.setLive({ live: true })

        test("gives every active, verified player one trial, and starts it on the account that runs", async () => {
            const owed = await api.player("owed")
            const owedId = await idOf("owed")
            const running = await seedAccount(owedId, "OwedMain", { desiredState: "running" })
            await seedAccount(owedId, "owedmain", { externalEvent: true })
            await signIn(owedId, "OwedMain")
            await api.signup("unverified")
            await api.player("disabled")
            await api.db.update(users).set({ status: "disabled" }).where(eq(users.username, "disabled"))
            await api.player("noaccounts")

            const before = await admin.api.billing.status()
            expect(before).toMatchObject({ billingLive: false, paystackConfigured: true })
            expect(await goLive()).toEqual({ billingLive: true, missing: [], paystackConfigured: true, paystackMode: "test", usersGettingTrial: 0 })

            const trials = await api.db.select().from(licences).where(eq(licences.source, "trial"))
            expect(trials).toHaveLength(before.usersGettingTrial)
            const [trial] = await licencesOf(owedId)
            expect(trial).toMatchObject({ source: "trial", days: 7, usedBy: owedId })
            expect(trial!.endsAt!.getTime() - trial!.startsAt!.getTime()).toBe(7 * DAY)
            expect(await noticesOf(owedId)).toEqual([{ kind: "trial_started", data: { endsAt: trial!.endsAt!.toISOString() }, accountId: null }])
            expect(await licencesOf(await idOf("noaccounts"))).toMatchObject([{ source: "trial", usedAt: null }])
            for (const none of ["unverified", "disabled", "boss"])
                expect(await licencesOf(await idOf(none)), none).toEqual([])
            // A main and its twin are one game account, and both keep running.
            expect(await api.db.select().from(trialGameAccounts).where(eq(trialGameAccounts.userId, owedId))).toHaveLength(1)
            expect((await owed.api.accounts.list()).every(a => a.entitled)).toBe(true)
            expect(await statesOf(owed)).toContainEqual({ id: running, entitled: true, desiredState: "running" })
            expect(await audited("admin.billing.go_live")).toMatchObject({ meta: { trialsGranted: before.usersGettingTrial, accountsKeptRunning: 0 } })

            const entry = await audited("admin.billing.go_live")
            await goLive()
            expect(await api.db.select().from(licences).where(eq(licences.source, "trial"))).toHaveLength(trials.length)
            expect(await audited("admin.billing.go_live"), "a repeat does nothing").toEqual(entry)
        })

        test("a player an admin let run three bots keeps all three: one on the trial, the others on 7 days as a gift", async () => {
            await setBilling(false)
            const p = await api.player("triple")
            const id = await idOf("triple")
            await api.db.update(users).set({ maxBots: 3 }).where(eq(users.id, id))
            const running = []
            for (const name of ["Triple1", "Triple2", "Triple3"]) {
                running.push(await seedAccount(id, name, { desiredState: "running" }))
                await signIn(id, name)
            }
            await seedAccount(id, "Triple4")

            await goLive()

            expect((await statesOf(p)).filter(a => a.entitled)).toEqual(running.map(accountId => ({ id: accountId, entitled: true, desiredState: "running" })))
            const held = await licencesOf(id)
            expect(held.map(l => [l.source, l.days]).toSorted()).toEqual([["admin", 7], ["admin", 7], ["trial", 7]])
            expect(held.every(l => l.startsAt !== null)).toBe(true)
            expect(await audited("admin.billing.go_live")).toMatchObject({ meta: { accountsKeptRunning: 2 } })
        })

        test("a licence that waited while billing was off starts, and a player with time gets no gift for that account", async () => {
            await setBilling(true)
            const p = await api.player("prepaid")
            const id = await idOf("prepaid")
            const accountId = await seedAccount(id, "Prepaid", { desiredState: "running" })
            await admin.api.billing.giveLicences({ userId: id, count: 1, days: 28, note: "paid early" })
            const [bought] = await licencesOf(id)
            await p.api.billing.useLicence({ licenceId: bought!.id, accountId })
            await setBilling(false)
            await signIn(id, "Prepaid")
            expect((await licencesOf(id))[0]!.startsAt).toBeNull()

            await goLive()

            const held = await licencesOf(id)
            expect(held.find(l => l.id === bought!.id)!.startsAt).not.toBeNull()
            expect(held.map(l => [l.source, l.usedAt !== null]).toSorted()).toEqual([["admin", true], ["trial", false]])
        })

        test("a game account another player's trial ran keeps running on a gift, and the trial stays unused", async () => {
            const first = await verifiedByLink("claimer")
            const used = await first.api.accounts.create(newAccount("Claimed"))
            const [trial] = await licencesOf(first.id)
            await first.api.billing.useLicence({ licenceId: trial!.id, accountId: used.id })
            await signIn(first.id, "Claimed")
            await first.api.accounts.remove({ ids: [used.id] })
            await setBilling(false)
            const p = await api.player("latecomer")
            const id = await idOf("latecomer")
            await seedAccount(id, "claimed", { desiredState: "running" })
            await goLive()
            expect((await licencesOf(id)).map(l => [l.source, l.usedAt !== null]).toSorted()).toEqual([["admin", true], ["trial", false]])
            expect((await statesOf(p))[0]).toMatchObject({ entitled: true, desiredState: "running" })
        })

        test("emails confirmed while going live end with one trial each", async () => {
            await setBilling(false)
            const waiting = await Promise.all(["during1", "during2", "during3"].map(async name => ({ name, p: await api.signup(name) })))
            await Promise.all([goLive(), ...waiting.map(({ p }) => p.api.auth.verifyEmail({ token: api.lastToken(p.email)! }))])
            for (const { name } of waiting)
                expect(await licencesOf(await idOf(name)), name).toMatchObject([{ source: "trial" }])
        })

        test("confirming an email gives one 7-day trial to use on an account, and its time waits for the first sign-in", async () => {
            const p = await verifiedByLink("fresh")
            const [trial, ...more] = await licencesOf(p.id)
            expect(more).toEqual([])
            expect(trial).toMatchObject({ source: "trial", days: 7, usedAt: null })
            expect(await noticesOf(p.id)).toEqual([])

            const account = await p.api.accounts.create(newAccount("Fresh"))
            expect(await start(p, [account.id])).toBe(`FORBIDDEN ${NO_LICENCE}`)
            await p.api.billing.useLicence({ licenceId: trial!.id, accountId: account.id })
            expect(await start(p, [account.id])).toBe("ok")
            expect((await p.api.accounts.list())[0]!.licence).toMatchObject({ waiting: true })
            await signIn(p.id, "Fresh")
            expect((await noticesOf(p.id)).map(n => n.kind)).toEqual(["trial_started"])
        })

        test("confirming a changed email grants nothing more", async () => {
            const p = await verifiedByLink("mover")
            await api.db.delete(licences).where(eq(licences.holderId, p.id))
            await p.api.account.changeEmail({ email: "mover2@example.test", password: PASSWORD })
            await p.api.account.confirmEmailChange({ token: api.lastToken("mover2@example.test")! })
            expect(await licencesOf(p.id)).toEqual([])
        })

        test("a game account that used one player's trial is refused another's, and takes any other licence", async () => {
            const first = await verifiedByLink("trial1")
            const account = await first.api.accounts.create(newAccount("Shared"))
            await first.api.billing.useLicence({ licenceId: (await licencesOf(first.id))[0]!.id, accountId: account.id })
            await signIn(first.id, "Shared")
            await first.api.accounts.remove({ ids: [account.id] })

            const second = await verifiedByLink("trial2")
            const again = await second.api.accounts.create(newAccount("shared"))
            const [trial] = await licencesOf(second.id)
            expect(await refusal(second.api.billing.useLicence({ licenceId: trial!.id, accountId: again.id }))).toMatch(new RegExp(` ${TRIAL_GAME_ACCOUNT_USED}$`))
            expect((await licencesOf(second.id))[0]!.usedAt).toBeNull()

            await admin.api.billing.giveLicences({ userId: second.id, count: 1, days: 28, note: "a paid one" })
            const [paid] = await api.db.select().from(licences).where(and(eq(licences.holderId, second.id), eq(licences.source, "admin")))
            await second.api.billing.useLicence({ licenceId: paid!.id, accountId: again.id })
            expect(await start(second, [again.id])).toBe("ok")

            // The first player's time is still there when they add the account again.
            const back = await first.api.accounts.create({ ...newAccount("Shared"), externalEvent: true })
            expect(await start(first, [back.id])).toBe("ok")
        })

        test("turning billing off puts players back on max_bots at once, and it is audited", async () => {
            const p = await api.player("lapsed")
            const id = await seedAccount(await idOf("lapsed"), "Lapsed1")
            expect(await start(p, [id])).toBe(`FORBIDDEN ${NO_LICENCE}`)

            const held = await api.db.select().from(licences).orderBy(licences.id)
            expect(await admin.api.billing.setLive({ live: false })).toMatchObject({ billingLive: false, usersGettingTrial: expect.any(Number) })
            try {
                expect(await api.db.select().from(licences).orderBy(licences.id)).toEqual(held)
                expect(await audited("admin.billing.back_to_free")).toBeDefined()
                expect(await p.api.accounts.list()).toMatchObject([{ id, entitled: true }])
                expect(await start(p, [id])).toBe("ok")
                expect(await refusal(p.api.accounts.create(newAccount()))).toBe(`FORBIDDEN ${PLAN_LIMIT}`)
            } finally {
                await setBilling(true)
            }
        })
    })
})
