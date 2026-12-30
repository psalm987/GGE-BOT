import { eq, sql } from "drizzle-orm"
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"
import { appSettings, gameAccounts, gameLoginHash, gameSignIns, licences, loadStanding, notifications, recordSignIn, trialGameAccounts, users } from "@gge/db"
import {
    cancelLicence, cancelUnstarted, endLicence, giveLicences, grantTrial, listLicences, mintLicences, moveWaiting, refuseLicensed, useCode, useLicence, withLicences,
} from "../src/services/licences.ts"
import { startApi, type Api } from "./harness.ts"

const DAY = 86_400_000
const now = new Date("2027-01-10T12:00:00Z")
const day = (n: number) => new Date(now.getTime() + n * DAY)
const refusal = (promise: Promise<unknown>) => promise.then(() => "ok", (e: { data?: { code?: string } }) => e.data?.code ?? String(e))

let api: Api
beforeAll(async () => { api = await startApi() })
afterAll(() => api.close())
beforeEach(async () => {
    await api.db.execute(sql`truncate ${users} restart identity cascade`)
    await api.db.insert(appSettings).values({ id: 1, billingLive: true }).onConflictDoUpdate({ target: appSettings.id, set: { billingLive: true } })
})

async function newUser(username: string, over: { maxBots?: number; role?: "admin" } = {}) {
    const [user] = await api.db.insert(users).values({ username, passwordHash: "x", ...over }).returning()
    return user!.id
}
const accountRow = async (ownerId: string, name: string, over: { externalEvent?: boolean; createdAt?: Date } = {}) =>
    (await api.db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: Buffer.from("x"), ...over }).returning())[0]!
const newAccount = async (...args: Parameters<typeof accountRow>) => (await accountRow(...args)).id
const login = (name: string) => ({ serverId: 26, name })
const signIn = (userId: string, name: string, at = now) => api.db.transaction(tx => recordSignIn(tx, userId, login(name), at))
const give = async (holderId: string, source: "admin" | "points" | "purchase" = "admin", days = 28) =>
    (await api.db.transaction(tx => mintLicences(tx, { holderId, source, days })))[0]!
const trial = async (userId: string) => (await api.db.transaction(tx => grantTrial(tx, userId)))!
const row = async (id: string) => (await api.db.select().from(licences).where(eq(licences.id, id)))[0]!
const times = async (id: string) => { const { startsAt, endsAt } = await row(id); return [startsAt, endsAt] }
const use = (userId: string, licenceId: string, accountId: string, at = now) => useLicence(api.db, userId, { licenceId, accountId }, at)
const standing = async (ids: string[], at = now) =>
    loadStanding(api.db, await api.db.select({ id: users.id, role: users.role, maxBots: users.maxBots }).from(users).where(sql`${users.id} in ${ids}`), at)

/** A player with one account that the bot has signed in to, and licences used on it one after another. */
async function queueOf(username: string, count: number) {
    const userId = await newUser(username)
    const accountId = await newAccount(userId, username)
    await signIn(userId, username)
    const ids = []
    for (let i = 0; i < count; i++) {
        const { id } = await give(userId)
        await use(userId, id, accountId)
        ids.push(id)
    }
    return { userId, accountId, ids }
}

describe("using a licence", () => {
    test("on a new game login it waits, and the first sign-in starts exactly 28 days once", async () => {
        const p = await newUser("fresh")
        const { id } = await give(p)
        await use(p, id, await newAccount(p, "Knight"))
        expect(await times(id)).toEqual([null, null])

        await signIn(p, "KNIGHT", day(1))
        expect(await times(id)).toEqual([day(1), day(29)])
        await signIn(p, "Knight", day(2))
        expect(await times(id)).toEqual([day(1), day(29)])
    })

    test("on a login the bot has signed in to it starts now, and the next ones queue at the exact end", async () => {
        const { ids } = await queueOf("known", 3)
        expect(await Promise.all(ids.map(times))).toEqual([[now, day(28)], [day(28), day(56)], [day(56), day(84)]])
    })

    test("another player's sign-in to the same login doesn't count", async () => {
        const [a, b] = [await newUser("a"), await newUser("b")]
        await signIn(a, "Shared")
        const { id } = await give(b)
        await use(b, id, await newAccount(b, "Shared"))
        expect(await times(id)).toEqual([null, null])
    })

    test("a second on a login that still waits is refused and stays unused", async () => {
        const p = await newUser("double")
        const account = await newAccount(p, "Once")
        await use(p, (await give(p)).id, account)
        const { id } = await give(p)
        expect(await refusal(use(p, id, account))).toBe("LICENCE_WAITING")
        expect((await row(id)).usedAt).toBeNull()
    })

    test("only the holder can, only once, only on their own account, and not once cancelled", async () => {
        const [p, other] = [await newUser("holder"), await newUser("other")]
        const [mine, theirs] = [await newAccount(p, "Mine"), await newAccount(other, "Theirs")]
        const [used, cancelled, fresh] = [await give(p), await give(p), await give(p)]
        await use(p, used.id, mine)
        await cancelLicence(api.db, p, cancelled.id, now)
        expect(await refusal(use(other, fresh.id, theirs))).toBe("LICENCE_NOT_FOUND")
        expect(await refusal(use(p, used.id, mine))).toBe("LICENCE_USED")
        expect(await refusal(use(p, cancelled.id, mine))).toBe("LICENCE_CANCELLED")
        expect(await refusal(use(p, fresh.id, theirs))).toBe("ACCOUNT_NOT_FOUND")
    })

    test("while billing is off nothing starts, and a go-live's next sign-in does", async () => {
        await api.db.update(appSettings).set({ billingLive: false })
        const p = await newUser("early")
        await signIn(p, "Early")
        const { id } = await give(p)
        await use(p, id, await newAccount(p, "Early"))
        expect(await signIn(p, "Early")).toBeUndefined()
        expect(await times(id)).toEqual([null, null])
        await api.db.update(appSettings).set({ billingLive: true })
        await signIn(p, "Early", day(3))
        expect(await times(id)).toEqual([day(3), day(31)])
    })
})

describe("codes", () => {
    test("only a bought licence has one", async () => {
        const p = await newUser("minter")
        expect((await give(p, "points")).code).toBeNull()
        expect((await give(p)).code).toBeNull()
        expect((await give(p, "purchase")).code).toMatch(/^GGE-/)
    })

    test("two players entering one at the same moment: one gets it", async () => {
        const buyer = await newUser("seller")
        const { id, code } = await give(buyer, "purchase")
        const players = [await newUser("r1"), await newUser("r2")]
        const accounts = [await newAccount(players[0]!, "R1"), await newAccount(players[1]!, "R2")]
        const results = await Promise.all(players.map((p, i) => refusal(useCode(api.db, p, { code: code!.toLowerCase(), accountId: accounts[i]! }, now))))
        expect(results.sort()).toEqual(["CODE_USED", "ok"])
        expect(players).toContain((await row(id)).holderId)
    })

    test("a refused account leaves the code unspent; unknown and cancelled codes say so", async () => {
        const [buyer, p] = [await newUser("seller2"), await newUser("clumsy")]
        const account = await newAccount(p, "Clumsy")
        await use(p, (await give(p)).id, account)
        const { id, code } = await give(buyer, "purchase")
        expect(await refusal(useCode(api.db, p, { code: code!, accountId: account }, now))).toBe("LICENCE_WAITING")
        expect(await row(id)).toMatchObject({ codeUsedAt: null, holderId: buyer })
        await cancelLicence(api.db, buyer, id, now)
        expect(await refusal(useCode(api.db, p, { code: code!, accountId: account }, now))).toBe("CODE_REVOKED")
        expect(await refusal(useCode(api.db, p, { code: "GGE-0000-0000-0000", accountId: account }, now))).toBe("CODE_INVALID")
        expect(await refusal(useCode(api.db, p, { code: "nonsense", accountId: account }, now))).toBe("CODE_INVALID")
    })

    test("one that came back unused belongs to who entered it, for good, even once the buyer is gone", async () => {
        const [buyer, p] = [await newUser("seller3"), await newUser("keeper")]
        const { id, code } = await give(buyer, "purchase")
        const typo = await newAccount(p, "Tpyo")
        await useCode(api.db, p, { code: code!, accountId: typo }, now)
        await api.db.transaction(async tx => {
            await tx.delete(gameAccounts).where(eq(gameAccounts.id, typo))
            expect(await moveWaiting(tx, p, login("Tpyo"), null, now)).toEqual({ returned: true })
        })
        const theirs = await newAccount(buyer, "Buyer")
        expect(await refusal(useCode(api.db, buyer, { code: code!, accountId: theirs }, now))).toBe("CODE_USED")
        expect(await refusal(use(buyer, id, theirs))).toBe("LICENCE_NOT_FOUND")
        await api.db.delete(users).where(eq(users.id, buyer))
        expect(await refusal(use(p, id, await newAccount(p, "Typo")))).toBe("ok")
    })

    test("the buyer sees who has one they gave away, not where, and the code is hidden once used", async () => {
        const [buyer, friend] = [await newUser("giver"), await newUser("friend")]
        const [purchase] = (await api.db.execute<{ id: string }>(sql`insert into purchases (buyer_id, seats, days, points, provider, status) values (${buyer}, 2, 28, 2, 'manual', 'paid') returning id`)).rows
        const [given, kept] = await api.db.transaction(tx => mintLicences(tx, { holderId: buyer, source: "purchase", days: 28, count: 2, purchaseId: purchase!.id }))
        const account = await newAccount(friend, "Friend")
        await useCode(api.db, friend, { code: given!.code!, accountId: account }, now)

        const seen = new Map((await listLicences(api.db, buyer, now)).map(l => [l.id, l]))
        expect(seen.get(given!.id)).toMatchObject({ state: "waiting", usable: false, code: null, givenTo: "friend", accountId: null })
        expect(seen.get(kept!.id)).toMatchObject({ state: "unused", usable: true, code: kept!.code, givenTo: null })
        expect(await listLicences(api.db, friend, now)).toMatchObject([{ id: given!.id, state: "waiting", code: null, givenTo: null, accountId: account }])
    })
})

describe("correcting or removing an account whose licence waits", () => {
    async function waitingOn(username: string, name: string, source: "admin" | "trial" = "admin", externalEvent = false) {
        const p = await newUser(username)
        const licence = source === "trial" ? await trial(p) : await give(p)
        const account = await newAccount(p, name, { externalEvent })
        await use(p, licence.id, account)
        return { p, account, id: licence.id }
    }
    const rename = (p: string, account: string, from: string, to: string) => api.db.transaction(async tx => {
        await tx.update(gameAccounts).set({ name: to }).where(eq(gameAccounts.id, account))
        return moveWaiting(tx, p, login(from), login(to), now)
    })

    test("a new login: it waits there", async () => {
        const { p, account, id } = await waitingOn("m1", "Old")
        expect(await rename(p, account, "Old", "New")).toEqual({ returned: false })
        expect(await row(id)).toMatchObject({ accountHash: gameLoginHash(login("New")), startsAt: null, usedBy: p })
    })

    test("a login signed in to before: it starts", async () => {
        const { p, account, id } = await waitingOn("m2", "Old")
        await signIn(p, "Known")
        await rename(p, account, "Old", "Known")
        expect(await times(id)).toEqual([now, day(28)])
    })

    test("a login with time left: it queues", async () => {
        const { p, account, id } = await waitingOn("m3", "Old")
        await signIn(p, "Busy")
        const busy = await newAccount(p, "Busy")
        await use(p, (await give(p)).id, busy)
        await api.db.delete(gameAccounts).where(eq(gameAccounts.id, busy))
        await rename(p, account, "Old", "Busy")
        expect(await times(id)).toEqual([day(28), day(56)])
    })

    test("a login that already waits: it comes back unused", async () => {
        const { p, account, id } = await waitingOn("m4", "Old")
        const twin = await newAccount(p, "Taken", { externalEvent: true })
        await use(p, (await give(p)).id, twin)
        expect(await rename(p, account, "Old", "Taken")).toEqual({ returned: true })
        expect(await row(id)).toMatchObject({ usedAt: null, usedBy: null, accountHash: null, holderId: p })
    })

    test("a change of capitals only leaves it alone", async () => {
        const { p, account, id } = await waitingOn("m5", "Old")
        expect(await rename(p, account, "Old", "OLD")).toEqual({ returned: false })
        expect((await row(id)).accountHash).toBe(gameLoginHash(login("Old")))
    })

    test("an event twin that still has the old login keeps it", async () => {
        const { p, account, id } = await waitingOn("m6", "Pair")
        await newAccount(p, "Pair", { externalEvent: true })
        expect(await rename(p, account, "Pair", "Solo")).toEqual({ returned: false })
        expect((await row(id)).accountHash).toBe(gameLoginHash(login("Pair")))
    })

    test("a trial gives up its claim on the mistyped login, and comes back unused from one another trial ran", async () => {
        const { p, account, id } = await waitingOn("m7", "Stranger", "trial")
        const { p: other } = await waitingOn("m8", "Claimed", "trial", true)
        expect(await rename(p, account, "Stranger", "Claimed")).toEqual({ returned: true })
        expect((await row(id)).usedAt).toBeNull()
        expect(await api.db.select({ userId: trialGameAccounts.userId, hash: trialGameAccounts.accountHash }).from(trialGameAccounts))
            .toEqual([{ userId: other, hash: gameLoginHash(login("Claimed")) }])
    })

    test("moving off a login with time left is refused until it ends", async () => {
        const { userId } = await queueOf("locked", 1)
        expect(await refusal(refuseLicensed(api.db, userId, login("LOCKED"), day(27)))).toBe("ACCOUNT_LICENSED")
        expect(await refusal(refuseLicensed(api.db, userId, login("locked"), day(28)))).toBe("ok")
    })
})

describe("trials", () => {
    test("one per player, even when four are asked for at once", async () => {
        const p = await newUser("racer")
        const results = await Promise.all(Array.from({ length: 4 }, () => api.db.transaction(tx => grantTrial(tx, p))))
        expect(results.filter(Boolean)).toHaveLength(1)
    })

    test("one per game account, and the player is told once, when the time starts", async () => {
        const [a, b] = [await newUser("t1"), await newUser("t2")]
        await use(a, (await trial(a)).id, await newAccount(a, "Prize"))
        expect(await refusal(use(b, (await trial(b)).id, await newAccount(b, "prize", { externalEvent: true })))).toBe("TRIAL_GAME_ACCOUNT_USED")
        expect(await api.db.select().from(notifications)).toEqual([])

        await signIn(a, "Prize")
        await signIn(a, "Prize", day(1))
        expect(await api.db.select().from(notifications)).toMatchObject([{ userId: a, kind: "trial_started", data: { endsAt: day(7).toISOString() } }])
    })

    test("any other licence starts without a message", async () => {
        await queueOf("quiet", 1)
        expect(await api.db.select().from(notifications)).toEqual([])
    })
})

describe("cancelling and ending", () => {
    test("cancelling a queued one closes the gap", async () => {
        const { userId, ids: [a, b, c, d] } = await queueOf("gap", 4)
        await cancelLicence(api.db, userId, b!, now)
        expect(await Promise.all([a!, c!, d!].map(times))).toEqual([[now, day(28)], [day(28), day(56)], [day(56), day(84)]])
        expect((await row(b!)).revokedAt).toEqual(now)
    })

    test("cancelling two queued ones together leaves no gap before a third", async () => {
        const { ids: [a, b, c, d] } = await queueOf("gaps", 4)
        const cancelled = await api.db.transaction(tx => withLicences(tx, sql`${licences.id} in ${[b, c]}`, [], (sp, rows) => cancelUnstarted(sp, rows, now)))
        expect(cancelled).toBe(2)
        expect(await Promise.all([a!, d!].map(times))).toEqual([[now, day(28)], [day(28), day(56)]])
    })

    test("a running one can't be cancelled, only ended, and then the next starts at once", async () => {
        const { userId, ids: [a, b] } = await queueOf("ender", 2)
        expect(await refusal(cancelLicence(api.db, userId, a!, day(1)))).toBe("LICENCE_STARTED")
        expect(await refusal(endLicence(api.db, userId, b!, day(1)))).toBe("LICENCE_NOT_RUNNING")
        await endLicence(api.db, userId, a!, day(10))
        expect(await Promise.all([a!, b!].map(times))).toEqual([[now, day(10)], [day(10), day(38)]])
    })

    test("ending one the instant it starts cancels it", async () => {
        const { userId, ids: [a, b] } = await queueOf("instant", 2)
        await endLicence(api.db, userId, a!, now)
        expect((await row(a!)).revokedAt).toEqual(now)
        expect(await times(b!)).toEqual([now, day(28)])
    })

    test("a code used while its licence is being cancelled ends one way or the other, never both", async () => {
        const [buyer, p] = [await newUser("seller4"), await newUser("quick")]
        const account = await newAccount(p, "Quick")
        const { id, code } = await give(buyer, "purchase")
        const [used, cancelled] = await Promise.all([refusal(useCode(api.db, p, { code: code!, accountId: account }, now)), refusal(cancelLicence(api.db, buyer, id, now))])
        expect(cancelled).toBe("ok")
        expect(["ok", "CODE_REVOKED"]).toContain(used)
        expect((await row(id)).revokedAt).toEqual(now)
    })

    test("an admin's gift is unused until the player uses it", async () => {
        const [admin, p] = [await newUser("chief", { role: "admin" }), await newUser("lucky")]
        await giveLicences(api.db, admin, { userId: p, count: 2, days: 10, note: "sorry" })
        expect(await listLicences(api.db, p, now)).toMatchObject([{ state: "unused", days: 10, usable: true, code: null }, { state: "unused" }])
    })
})

describe("loadStanding", () => {
    test("with billing live exactly the accounts with time run, each until its own end", async () => {
        const p = await newUser("many", { maxBots: 1 })
        const [old, licensed, waiting] = [await newAccount(p, "Old", { createdAt: new Date("2026-01-01") }), await newAccount(p, "Licensed"), await newAccount(p, "Waiting")]
        const twin = await newAccount(p, "LICENSED", { externalEvent: true })
        await signIn(p, "Licensed")
        await use(p, (await give(p)).id, licensed)
        await use(p, (await give(p)).id, waiting)

        const { entitled, cover, mainOf, nextChange } = await standing([p])
        expect([...entitled].sort()).toEqual([licensed, twin, waiting].sort())
        expect(cover.get(licensed)).toEqual({ waiting: false, endsAt: day(28), isTrial: false })
        expect(cover.get(waiting)).toEqual({ waiting: true })
        expect(cover.has(old)).toBe(false)
        expect(mainOf.get(twin)).toBe(licensed)
        expect(nextChange.get(p)).toEqual(day(28))
        expect([...(await standing([p], day(28))).entitled]).toEqual([waiting])
    })

    test("two players with one game login don't share time, and an admin needs none", async () => {
        const [a, b, boss] = [await newUser("s1"), await newUser("s2"), await newUser("boss", { role: "admin" })]
        const [mine, , admins] = [await newAccount(a, "Joint"), await newAccount(b, "Joint", { externalEvent: true }), await newAccount(boss, "Boss")]
        await use(a, (await give(a)).id, mine)
        expect([...(await standing([a, b, boss])).entitled].sort()).toEqual([mine, admins].sort())
    })

    test("while billing is off the oldest max_bots run and licences don't count", async () => {
        const p = await newUser("free", { maxBots: 1 })
        const old = await newAccount(p, "First", { createdAt: new Date("2026-01-01") })
        const later = await newAccount(p, "Second")
        await use(p, (await give(p)).id, later)
        await api.db.update(appSettings).set({ billingLive: false })
        const { entitled, cover, nextChange } = await standing([p])
        expect([[...entitled], cover.size, nextChange.size]).toEqual([[old], 0, 0])
    })
})

test("recordSignIn remembers the first sign-in only", async () => {
    const p = await newUser("memory")
    await signIn(p, "Memo", day(1))
    await signIn(p, "MEMO", day(2))
    expect(await api.db.select().from(gameSignIns)).toEqual([{ userId: p, accountHash: gameLoginHash(login("Memo")), firstAt: day(1) }])
})
