import { randomBytes } from "node:crypto"
import { alias } from "drizzle-orm/pg-core"
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm"
import {
    ACCOUNT_LICENSED, CODE_INVALID, CODE_REVOKED, CODE_USED, LICENCE_CANCELLED, LICENCE_USED, LICENCE_WAITING, TRIAL_GAME_ACCOUNT_USED,
    codeFromBytes, licenceState, normalizeCode, type AdminLicence, type Licence, type LicenceSource,
} from "@gge/contracts"
import { appSettings, gameAccounts, gameLoginHash, gameSignIns, isBilled, licences, loadStanding, purchases, tellTrialStarted, users, type Db, type GameLogin, type OwnerRow, type Standing } from "@gge/db"
import { audit } from "./audit.ts"
import { alertsChanged } from "./realtime.ts"
import { claimTrialAccounts, releaseTrialAccount } from "./trial-guard.ts"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">
export type Tx = Pick<Db, "select" | "insert" | "update" | "delete" | "transaction">
type LicenceRow = typeof licences.$inferSelect

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Every write to a player's licences, points or accounts takes this first, so they take turns. The order that keeps two
 * writers from waiting on each other: the settings row or the purchase, then the players by id, then the licences.
 */
export async function lockUsers(tx: Reader, ids: string[]) {
    if (ids.length)
        await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids)).orderBy(asc(users.id)).for("update")
}

type NewLicences = { holderId: string; source: LicenceSource; days: number; count?: number; purchaseId?: string; grantedBy?: string; note?: string }

/** The one way licences are made. Only a bought one gets a code, because only it can be given away. */
export async function mintLicences(tx: Tx, { count = 1, ...licence }: NewLicences): Promise<LicenceRow[]> {
    await lockUsers(tx, [licence.holderId])
    return tx.insert(licences).values(Array.from({ length: count }, () =>
        ({ ...licence, code: licence.source === "purchase" ? codeFromBytes(randomBytes(12)) : null }))).returning()
}

/** Gives the player their one free trial to use, or returns undefined when they have had it. Callers decide whether billing is live. */
export async function grantTrial(tx: Tx, userId: string) {
    await lockUsers(tx, [userId])
    const [had] = await tx.select({ id: licences.id }).from(licences).where(and(eq(licences.holderId, userId), eq(licences.source, "trial")))
    if (had)
        return undefined
    const [settings] = await tx.select({ trialDays: appSettings.trialDays }).from(appSettings)
    const [trial] = await mintLicences(tx, { holderId: userId, source: "trial", days: settings?.trialDays ?? 7 })
    return trial
}

const onLogin = (userId: string, accountHash: string) => and(eq(licences.usedBy, userId), eq(licences.accountHash, accountHash), isNull(licences.revokedAt))

/**
 * Puts an unused licence on a game login. Its time queues behind time the login has, or starts now if the bot has signed
 * in there for this player, or waits for that sign-in. The caller has locked the player and the licence.
 */
export async function attach(tx: Tx, licence: LicenceRow, userId: string, login: GameLogin, now: Date) {
    const accountHash = gameLoginHash(login)
    const held = await tx.select().from(licences).where(onLogin(userId, accountHash))
    if (held.some(other => licenceState(other, now) === "waiting"))
        throw fail("CONFLICT", LICENCE_WAITING)
    if (licence.source === "trial" && !await claimTrialAccounts(tx, userId, [login]))
        throw fail("FORBIDDEN", TRIAL_GAME_ACCOUNT_USED)
    const ends = held.flatMap(({ endsAt }) => endsAt && endsAt > now ? [endsAt.getTime()] : [])
    const startsAt = ends.length ? new Date(Math.max(...ends)) : await signedInBefore(tx, userId, accountHash) ? now : null
    const endsAt = startsAt && new Date(startsAt.getTime() + licence.days * DAY_MS)
    await tx.update(licences).set({ holderId: userId, usedBy: userId, usedAt: now, accountHash, startsAt, endsAt }).where(eq(licences.id, licence.id))
    if (licence.source === "trial" && endsAt)
        await tellTrialStarted(tx, userId, endsAt)
}

/** While billing is off, or off for this user, no time starts, as in recordSignIn; turning it on starts it. */
async function signedInBefore(tx: Reader, userId: string, accountHash: string) {
    if (!await isBilled(tx, userId))
        return false
    const [found] = await tx.select({ at: gameSignIns.firstAt }).from(gameSignIns)
        .where(and(eq(gameSignIns.userId, userId), eq(gameSignIns.accountHash, accountHash)))
    return !!found
}

async function ownAccount(tx: Reader, userId: string, accountId: string) {
    const [account] = await tx.select({ serverId: gameAccounts.serverId, name: gameAccounts.name }).from(gameAccounts)
        .where(and(eq(gameAccounts.id, accountId), eq(gameAccounts.ownerId, userId)))
    if (!account)
        throw fail("NOT_FOUND", "ACCOUNT_NOT_FOUND")
    return account
}

/** Uses one of the player's own licences on one of their game accounts. */
export async function useLicence(db: Db, userId: string, { licenceId, accountId }: { licenceId: string; accountId: string }, now = new Date()) {
    await db.transaction(async tx => {
        await lockUsers(tx, [userId])
        const [licence] = await tx.select().from(licences).where(and(eq(licences.id, licenceId), eq(licences.holderId, userId))).for("update")
        if (!licence)
            throw fail("NOT_FOUND", "LICENCE_NOT_FOUND")
        if (licence.revokedAt)
            throw fail("CONFLICT", LICENCE_CANCELLED)
        if (licence.usedAt)
            throw fail("CONFLICT", LICENCE_USED)
        await attach(tx, licence, userId, await ownAccount(tx, userId, accountId), now)
        await audit(tx, { actorId: userId, action: "billing.licence.use", targetType: "licence", targetId: licence.id, meta: { accountId } })
        await alertsChanged(tx, userId)
    })
}

/**
 * Uses the licence behind a code, for whoever enters it, its buyer included. Two who enter one code take turns on the
 * licence row, and the second finds it used. A refusal leaves the code unspent.
 */
export async function useCode(db: Db, userId: string, { code: typed, accountId }: { code: string; accountId: string }, now = new Date()) {
    const code = normalizeCode(typed)
    if (!code)
        throw fail("NOT_FOUND", CODE_INVALID)
    await db.transaction(async tx => {
        await lockUsers(tx, [userId])
        const [licence] = await tx.select().from(licences).where(eq(licences.code, code)).for("update")
        if (!licence)
            throw fail("NOT_FOUND", CODE_INVALID)
        if (licence.codeUsedAt || licence.usedAt)
            throw fail("CONFLICT", CODE_USED)
        if (licence.revokedAt)
            throw fail("CONFLICT", CODE_REVOKED)
        await attach(tx, licence, userId, await ownAccount(tx, userId, accountId), now)
        await tx.update(licences).set({ codeUsedAt: now }).where(eq(licences.id, licence.id))
        await audit(tx, { actorId: userId, action: "billing.code.redeem", targetType: "licence", targetId: licence.id, meta: { accountId } })
        await alertsChanged(tx, userId)
    })
}

/**
 * Call it after an account's server or name changed, or it was removed (`after` null), with the player locked. A licence
 * that waits on the old login moves to the new one. Returns whether it came back to unused instead: the account is gone,
 * or the new login can't take it. An event twin or main that still has the old login keeps it.
 */
export async function moveWaiting(tx: Tx, userId: string, before: GameLogin, after: GameLogin | null, now = new Date()) {
    const from = gameLoginHash(before)
    if (after && gameLoginHash(after) === from)
        return false
    const accounts = await tx.select({ serverId: gameAccounts.serverId, name: gameAccounts.name }).from(gameAccounts).where(eq(gameAccounts.ownerId, userId))
    if (accounts.some(account => gameLoginHash(account) === from))
        return false
    const waiting = (await tx.select().from(licences).where(onLogin(userId, from)).for("update")).find(licence => licenceState(licence, now) === "waiting")
    if (!waiting)
        return false
    await tx.update(licences).set({ usedBy: null, usedAt: null, accountHash: null }).where(eq(licences.id, waiting.id))
    if (waiting.source === "trial")
        await releaseTrialAccount(tx, userId, from)
    await alertsChanged(tx, userId)
    if (!after)
        return true
    try {
        await tx.transaction(sp => attach(sp, waiting, userId, after, now))
        return false
    } catch (error) {
        const refusal = (error as { data?: { code?: string } }).data?.code
        if (refusal === LICENCE_WAITING || refusal === TRIAL_GAME_ACCOUNT_USED)
            return true
        throw error
    }
}

/** Refuses to move an account off a login with time left: the time would stay behind. */
export async function refuseLicensed(tx: Reader, userId: string, login: GameLogin, now = new Date()) {
    const held = await tx.select().from(licences).where(onLogin(userId, gameLoginHash(login)))
    if (held.some(licence => ["queued", "running"].includes(licenceState(licence, now))))
        throw fail("CONFLICT", ACCOUNT_LICENSED)
}

class UsedMeanwhile extends Error {}

/**
 * Runs `work` on these licences with them, the players who used them and `alsoLock` locked. The players come first, so
 * who they are is read before the lock and checked after it; someone who used one in between makes it start over.
 */
export async function withLicences<T>(tx: Tx, where: SQL, alsoLock: string[], work: (tx: Tx, rows: LicenceRow[]) => Promise<T>): Promise<T> {
    for (;;) {
        const users = await tx.select({ id: licences.usedBy }).from(licences).where(where)
        const locked = [...new Set([...alsoLock, ...users.flatMap(({ id }) => id ?? [])])]
        try {
            // A savepoint, so starting over lets go of the locks and takes them all again in order.
            return await tx.transaction(async sp => {
                await lockUsers(sp, locked)
                const rows = await sp.select().from(licences).where(where).orderBy(asc(licences.id)).for("update")
                if (rows.some(({ usedBy }) => usedBy && !locked.includes(usedBy)))
                    throw new UsedMeanwhile()
                return work(sp, rows)
            })
        } catch (error) {
            if (!(error instanceof UsedMeanwhile))
                throw error
        }
    }
}

/** Moves the licences queued behind one that is going earlier, by the time it had left at `now`. */
async function closeGap(tx: Tx, gone: LicenceRow, now: Date) {
    if (!gone.usedBy || !gone.accountHash)
        return
    const from = Math.max(gone.startsAt!.getTime(), now.getTime())
    const cut = sql`make_interval(secs => ${(gone.endsAt!.getTime() - from) / 1000})`
    await tx.update(licences).set({ startsAt: sql`${licences.startsAt} - ${cut}`, endsAt: sql`${licences.endsAt} - ${cut}` })
        .where(and(onLogin(gone.usedBy, gone.accountHash), gte(licences.startsAt, gone.endsAt!)))
}

/** Cancels those of these locked licences whose time hasn't started, and returns how many. */
export async function cancelUnstarted(tx: Tx, rows: LicenceRow[], now: Date) {
    const going = rows.filter(row => ["unused", "waiting", "queued"].includes(licenceState(row, now)))
        // Latest first: closeGap moves only later ones, so each row here is still where it was read.
        .sort((a, b) => (b.startsAt?.getTime() ?? 0) - (a.startsAt?.getTime() ?? 0))
    for (const row of going) {
        await tx.update(licences).set({ revokedAt: now }).where(eq(licences.id, row.id))
        if (row.startsAt)
            await closeGap(tx, row, now)
        else if (row.source === "trial" && row.usedBy && row.accountHash)
            await releaseTrialAccount(tx, row.usedBy, row.accountHash)
    }
    for (const id of new Set(going.flatMap(({ usedBy, holderId }) => [usedBy, holderId]).filter(id => id !== null)))
        await alertsChanged(tx, id)
    return going.length
}

const theOne = ([licence]: LicenceRow[]) => {
    if (!licence)
        throw fail("NOT_FOUND", "LICENCE_NOT_FOUND")
    return licence
}

/** An admin cancels a licence whose time hasn't started. A repeat changes nothing. */
export async function cancelLicence(db: Db, actorId: string, licenceId: string, now = new Date()) {
    await db.transaction(tx => withLicences(tx, eq(licences.id, licenceId), [], async (tx, rows) => {
        const licence = theOne(rows)
        if (licence.revokedAt)
            return
        if (!await cancelUnstarted(tx, [licence], now))
            throw fail("CONFLICT", "LICENCE_STARTED")
        await audit(tx, { actorId, action: "admin.billing.cancel_licence", targetType: "licence", targetId: licenceId, meta: { userId: licence.usedBy ?? licence.holderId } })
    }))
}

/** An admin ends a running licence now. One queued behind it starts at once. */
export async function endLicence(db: Db, actorId: string, licenceId: string, now = new Date()) {
    await db.transaction(tx => withLicences(tx, eq(licences.id, licenceId), [], async (tx, rows) => {
        const licence = theOne(rows)
        if (licenceState(licence, now) !== "running")
            throw fail("CONFLICT", "LICENCE_NOT_RUNNING")
        // One that starts this instant would be left with no length, which the table refuses.
        const change = licence.startsAt!.getTime() === now.getTime() ? { revokedAt: now } : { endsAt: now }
        await tx.update(licences).set(change).where(eq(licences.id, licenceId))
        await closeGap(tx, licence, now)
        if (licence.usedBy)
            await alertsChanged(tx, licence.usedBy)
        await audit(tx, { actorId, action: "admin.billing.end_licence", targetType: "licence", targetId: licenceId, meta: { userId: licence.usedBy, endedAt: now, wouldHaveEndedAt: licence.endsAt } })
    }))
}

/** An admin gives a player unused licences. */
export async function giveLicences(db: Db, actorId: string, { userId, count, days, note }: { userId: string; count: number; days: number; note: string }) {
    await db.transaction(async tx => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
        if (!user)
            throw fail("NOT_FOUND", "USER_NOT_FOUND")
        await mintLicences(tx, { holderId: userId, source: "admin", days, count, grantedBy: actorId, note })
        await alertsChanged(tx, userId)
        await audit(tx, { actorId, action: "admin.billing.give_licences", targetType: "user", targetId: userId, meta: { count, days, note } })
    })
}

/** What an account that could run before a go-live, and that no trial covers, gets so that its bot keeps running. */
const GO_LIVE_GIFT_DAYS = 7

/**
 * What turning billing on does for the users it now covers, called right after the switch is set, with them locked in id order. Licences that waited on a
 * login the bot has signed in to start, because a running bot won't sign in again. Then every account in `before`, the
 * standing from before the switch, that may run and has no time gets some: the player's trial, or a gift.
 */
export async function grantGoLive(tx: Tx, players: (OwnerRow & { verified: boolean })[], before: Standing, now: Date) {
    const started = await tx.update(licences)
        .set({ startsAt: now, endsAt: sql`${now.toISOString()}::timestamptz + make_interval(hours => ${licences.days} * 24)` })
        .from(gameSignIns)
        .where(and(
            eq(gameSignIns.userId, licences.usedBy), eq(gameSignIns.accountHash, licences.accountHash),
            inArray(licences.usedBy, players.map(player => player.id)), isNotNull(licences.usedAt), isNull(licences.startsAt), isNull(licences.revokedAt),
        )).returning({ userId: licences.usedBy, source: licences.source, endsAt: licences.endsAt })
    for (const { userId, source, endsAt } of started)
        if (source === "trial")
            await tellTrialStarted(tx, userId!, endsAt!)

    const { cover } = await loadStanding(tx, players, now)
    const accountsOf = Map.groupBy(before.accounts.filter(account => before.entitled.has(account.id)), account => account.ownerId)
    const granted = { trials: 0, gifts: 0 }
    for (const player of players) {
        if (player.verified && await grantTrial(tx, player.id))
            granted.trials++
        let [trial] = await tx.select().from(licences)
            .where(and(eq(licences.holderId, player.id), eq(licences.source, "trial"), isNull(licences.usedAt), isNull(licences.revokedAt)))
        const oldestFirst = (accountsOf.get(player.id) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
        // A main and its event twin share their time, so each login is looked at once.
        for (const account of new Map(oldestFirst.map(account => [gameLoginHash(account), account])).values()) {
            if (cover.has(account.id))
                continue
            if (trial && await claimTrialAccounts(tx, player.id, [account])) {
                await attach(tx, trial, player.id, account, now)
                trial = undefined
                continue
            }
            const [gift] = await mintLicences(tx, { holderId: player.id, source: "admin", days: GO_LIVE_GIFT_DAYS, note: "Given when licences went live" })
            await attach(tx, gift!, player.id, account, now)
            granted.gifts++
        }
    }
    return granted
}

const holders = alias(users, "holders")
const usedByUser = alias(users, "used_by_user")
const granters = alias(users, "granters")

/** Licences as admins see them, newest first. */
export async function adminLicences(db: Reader, where: SQL | undefined, now = new Date()): Promise<AdminLicence[]> {
    const rows = await db.select({ licence: licences, holder: holders.username, user: usedByUser.username, grantedBy: granters.username }).from(licences)
        .leftJoin(purchases, eq(purchases.id, licences.purchaseId))
        .leftJoin(holders, eq(holders.id, licences.holderId))
        .leftJoin(usedByUser, eq(usedByUser.id, licences.usedBy))
        .leftJoin(granters, eq(granters.id, licences.grantedBy))
        .where(where).orderBy(desc(licences.createdAt), asc(licences.id))
    const userIds = [...new Set(rows.flatMap(({ licence }) => licence.usedBy ?? []))]
    const accounts = userIds.length
        ? await db.select({ ownerId: gameAccounts.ownerId, serverId: gameAccounts.serverId, name: gameAccounts.name }).from(gameAccounts).where(inArray(gameAccounts.ownerId, userIds))
        : []
    const nameOn = new Map(accounts.map(account => [`${account.ownerId}:${gameLoginHash(account)}`, account.name]))
    return rows.map(({ licence, holder, user, grantedBy }) => ({
        id: licence.id, purchaseId: licence.purchaseId, source: licence.source, state: licenceState(licence, now), days: licence.days, code: licence.code,
        holder: user ?? holder, account: nameOn.get(`${licence.usedBy}:${licence.accountHash}`) ?? null,
        startsAt: licence.startsAt, endsAt: licence.endsAt, createdAt: licence.createdAt, grantedBy, note: licence.note,
    }))
}

/** Every licence the user holds, used or bought. Join `purchases` on the licence's purchase to use it. */
export const licencesOf = (userId: string) => or(eq(licences.holderId, userId), eq(licences.usedBy, userId), eq(purchases.buyerId, userId))

/** The licences a player holds, used or bought, newest first. */
export async function listLicences(db: Reader, userId: string, now = new Date()): Promise<Licence[]> {
    const [rows, accounts] = await Promise.all([
        db.select({ licence: licences, buyerId: purchases.buyerId, holder: holders.username, user: usedByUser.username }).from(licences)
            .leftJoin(purchases, eq(purchases.id, licences.purchaseId))
            .leftJoin(holders, eq(holders.id, licences.holderId))
            .leftJoin(usedByUser, eq(usedByUser.id, licences.usedBy))
            .where(licencesOf(userId))
            .orderBy(desc(licences.createdAt), asc(licences.id)),
        db.select({ id: gameAccounts.id, serverId: gameAccounts.serverId, name: gameAccounts.name }).from(gameAccounts)
            .where(eq(gameAccounts.ownerId, userId)).orderBy(desc(gameAccounts.externalEvent)),
    ])
    // Mains come last, so they win over their event twins.
    const accountOn = new Map(accounts.map(account => [gameLoginHash(account), account.id]))
    return rows.map(({ licence, buyerId, holder, user }) => {
        const state = licenceState(licence, now)
        const usable = state === "unused" && licence.holderId === userId
        const givenAway = !!licence.codeUsedAt && (licence.usedBy ?? licence.holderId) !== userId
        return {
            id: licence.id, source: licence.source, state, days: licence.days, usable,
            code: usable && buyerId === userId && !licence.codeUsedAt ? licence.code : null,
            accountId: licence.usedBy === userId && licence.accountHash ? accountOn.get(licence.accountHash) ?? null : null,
            givenTo: givenAway ? user ?? holder : null,
            startsAt: licence.startsAt, endsAt: licence.endsAt, createdAt: licence.createdAt,
        }
    })
}
