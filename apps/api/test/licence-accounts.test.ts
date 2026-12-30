import { eq } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { ACCOUNT_LIMIT, MAX_ACCOUNTS, NO_LICENCE, PLAN_LIMIT } from "@gge/contracts"
import { appSettings, gameAccounts, recordSignIn, users } from "@gge/db"
import { sealFor } from "@gge/crypto"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
})
afterAll(() => api.close())
beforeEach(() => setBilling(true))

const DAY = 24 * 60 * 60 * 1000
const setBilling = (billingLive: boolean) => api.db.update(appSettings).set({ billingLive })
const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => `${e.code} ${e.data?.code}`)
const unique = () => `acc${Math.random().toString(36).slice(2, 10)}`
const newAccount = (name = unique()) => ({ name, serverId: 26, password: "pw", externalEvent: false, plugins: {} })

async function player() {
    const username = unique()
    const p = await api.player(username)
    const [user] = await api.db.select({ id: users.id }).from(users).where(eq(users.username, username))
    return { ...p, id: user!.id }
}
type Player = Awaited<ReturnType<typeof player>>
const start = (p: Player, ids: string[]) => refusal(p.api.accounts.setDesiredState({ ids, state: "running" }))
const signIn = (p: Player, name: string, at?: Date) => api.db.transaction(tx => recordSignIn(tx, p.id, { serverId: 26, name }, at))
/** Uses a gift of `days` on the account and returns the licence's id. */
async function license(p: Player, accountId: string, days = 28) {
    await admin.api.billing.giveLicences({ userId: p.id, count: 1, days, note: "test gift" })
    const licenceId = (await p.api.billing.licences()).find(l => l.usable)!.id
    await p.api.billing.useLicence({ licenceId, accountId })
    return licenceId
}

describe("with billing live", () => {
    test("accounts can be added without a licence, and only those with time start", async () => {
        const p = await player()
        const [a, b] = [await p.api.accounts.create(newAccount()), await p.api.accounts.create(newAccount())]
        expect(a).toMatchObject({ entitled: false, licence: null })
        expect(await start(p, [a.id])).toBe(`FORBIDDEN ${NO_LICENCE}`)
        await license(p, a.id)
        expect(await start(p, [a.id, b.id]), "all or none").toBe(`FORBIDDEN ${NO_LICENCE}`)
        expect(await start(p, [a.id])).toBe("ok")
        expect((await p.api.accounts.list()).map(x => [x.id, x.entitled, x.desiredState])).toEqual([[a.id, true, "running"], [b.id, false, "stopped"]])
    })

    test("max_bots is ignored, whether high or low", async () => {
        const p = await player()
        await api.db.update(users).set({ maxBots: 0 }).where(eq(users.id, p.id))
        const { id } = await p.api.accounts.create(newAccount())
        await license(p, id)
        expect(await start(p, [id])).toBe("ok")
        await api.db.update(users).set({ maxBots: 5 }).where(eq(users.id, p.id))
        expect(await start(p, [(await p.api.accounts.create(newAccount())).id])).toBe(`FORBIDDEN ${NO_LICENCE}`)
    })

    test("lowering max_bots stops nothing", async () => {
        const p = await player()
        const { id } = await p.api.accounts.create(newAccount())
        await license(p, id)
        await start(p, [id])
        await admin.api.users.setMaxBots({ id: p.id, maxBots: 0 })
        expect((await p.api.accounts.list())[0]!.desiredState).toBe("running")
    })

    test("time that has ended is no licence", async () => {
        const p = await player()
        const { id, name } = await p.api.accounts.create(newAccount())
        await license(p, id, 1)
        await signIn(p, name, new Date(Date.now() - 2 * DAY))
        expect(await start(p, [id])).toBe(`FORBIDDEN ${NO_LICENCE}`)
    })

    test(`the ${MAX_ACCOUNTS + 1}st account is refused, and its twin isn't counted`, async () => {
        const p = await player()
        const rows = await api.db.insert(gameAccounts).values(Array.from({ length: MAX_ACCOUNTS }, () => ({ ownerId: p.id, name: unique(), serverId: 26, passwordSealed: sealFor(api.keys.publicKey, "pw") }))).returning()
        const error = await p.api.accounts.create(newAccount()).catch((e: unknown) => e)
        expect(error).toMatchObject({ code: "FORBIDDEN", data: { code: ACCOUNT_LIMIT, params: { count: MAX_ACCOUNTS } } })
        expect(await refusal(p.api.accounts.create({ ...newAccount(rows[0]!.name), externalEvent: true }))).toBe("ok")
    })

    test("renaming moves a licence that waits, starts it on a known login, and is refused once time has started", async () => {
        const p = await player()
        const { id } = await p.api.accounts.create(newAccount("Mistyped"))
        const licenceId = await license(p, id)
        expect(await p.api.accounts.update({ id, name: "Correct" })).toMatchObject({ name: "Correct", entitled: true, licenceReturned: false, licence: { waiting: true } })
        await signIn(p, "correct")
        expect((await p.api.accounts.list())[0]!.licence).toMatchObject({ waiting: false })
        expect(await refusal(p.api.accounts.update({ id, name: "Another" }))).toMatch(/ ACCOUNT_LICENSED$/)
        expect(await refusal(p.api.accounts.update({ id, serverId: 27 }))).toMatch(/ ACCOUNT_LICENSED$/)
        expect(await refusal(p.api.accounts.update({ id, name: "CORRECT", password: "new" })), "capitals are the same login").toBe("ok")
        expect((await p.api.billing.licences())[0]).toMatchObject({ id: licenceId, accountId: id })
    })

    test("removing an account gives back a licence that waits, and keeps started time for when it's added again", async () => {
        const p = await player()
        const waiting = await p.api.accounts.create(newAccount())
        await license(p, waiting.id)
        expect(await p.api.accounts.remove({ ids: [waiting.id] })).toEqual({ licenceReturned: true })
        expect((await p.api.billing.licences())[0]).toMatchObject({ state: "unused", usable: true })

        const account = await p.api.accounts.create(newAccount("Returning"))
        const licenceId = (await p.api.billing.licences())[0]!.id
        await p.api.billing.useLicence({ licenceId, accountId: account.id })
        await signIn(p, "Returning")
        expect(await p.api.accounts.remove({ ids: [account.id] })).toEqual({ licenceReturned: false })
        const again = await p.api.accounts.create(newAccount("returning"))
        expect(again).toMatchObject({ entitled: true, licence: { waiting: false } })
    })

    test("removing a main keeps the waiting licence for the twin that is left", async () => {
        const p = await player()
        const main = await p.api.accounts.create(newAccount("Paired"))
        await p.api.accounts.create({ ...newAccount("Paired"), externalEvent: true })
        await license(p, main.id)
        expect(await p.api.accounts.remove({ ids: [main.id] })).toEqual({ licenceReturned: false })
        expect(await p.api.accounts.list()).toMatchObject([{ externalEvent: true, entitled: true }])
    })
})

test("turning billing off puts the player back on max_bots at once", async () => {
    const p = await player()
    const { id } = await p.api.accounts.create(newAccount())
    expect(await start(p, [id])).toBe(`FORBIDDEN ${NO_LICENCE}`)
    await setBilling(false)
    expect(await p.api.accounts.list()).toMatchObject([{ id, entitled: true }])
    expect(await start(p, [id])).toBe("ok")
    expect(await refusal(p.api.accounts.create(newAccount()))).toBe(`FORBIDDEN ${PLAN_LIMIT}`)
    expect(await p.api.accounts.update({ id, name: unique() })).toMatchObject({ licenceReturned: false })
})

test("the account limit a player is shown is max_bots while billing is off, and the same for everyone while it is live", async () => {
    const p = await player()
    await api.db.update(users).set({ maxBots: 5 }).where(eq(users.id, p.id))
    const shown = async () => (await p.api.auth.me())!.accountLimit
    expect(await shown()).toBe(MAX_ACCOUNTS)
    await setBilling(false)
    expect(await shown()).toBe(5)
})
