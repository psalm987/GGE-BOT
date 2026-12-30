import { and, desc, eq, lt, lte, sql } from "drizzle-orm"
import { LICENCE_DAYS, NOT_ENOUGH_POINTS, type BillingSettings, type PointsRedemption, type PointsSummary, type UserLicences } from "@gge/contracts"
import { appSettings, pointsLedger, users, type Db } from "@gge/db"
import { audit } from "./audit.ts"
import { adminLicences, licencesOf, lockUsers, mintLicences } from "./licences.ts"
import { alertsChanged } from "./realtime.ts"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">

const settingsColumns = {
    trialDays: appSettings.trialDays, pointsRedeemCost: appSettings.pointsRedeemCost,
    licencePriceMinor: appSettings.licencePriceMinor, licenceCurrency: appSettings.licenceCurrency, licencePoints: appSettings.licencePoints,
}

export async function billingSettings(db: Reader): Promise<BillingSettings> {
    const [settings] = await db.select(settingsColumns).from(appSettings)
    return settings!
}

export async function updateBillingSettings(db: Db, actorId: string, changes: Partial<BillingSettings>) {
    return db.transaction(async tx => {
        const [from] = await tx.select(settingsColumns).from(appSettings).for("update")
        const after = { ...from!, ...changes }
        if ((after.licencePriceMinor === null) !== (after.licenceCurrency === null))
            throw fail("BAD_REQUEST", "PRICE_NEEDS_CURRENCY")
        const [to] = await tx.update(appSettings).set({ ...changes, updatedAt: new Date() }).returning(settingsColumns)
        await audit(tx, { actorId, action: "admin.billing.settings", meta: { from, to } })
        return to!
    })
}

/** The user's points up to and including ledger row `upTo`, or all of them. */
export async function pointsBalance(db: Reader, userId: string, upTo?: number) {
    const [row] = await db.select({ balance: sql<number>`coalesce(sum(${pointsLedger.delta}), 0)::int` }).from(pointsLedger)
        .where(and(eq(pointsLedger.userId, userId), upTo === undefined ? undefined : lte(pointsLedger.id, upTo)))
    return row!.balance
}

export async function pointsSummary(db: Reader, userId: string, { before, limit }: { before?: number; limit: number }): Promise<PointsSummary> {
    const [balance, settings, history] = await Promise.all([
        pointsBalance(db, userId),
        billingSettings(db),
        db.select({ id: pointsLedger.id, delta: pointsLedger.delta, reason: pointsLedger.reason, createdAt: pointsLedger.createdAt }).from(pointsLedger)
            .where(and(eq(pointsLedger.userId, userId), before ? lt(pointsLedger.id, before) : undefined))
            .orderBy(desc(pointsLedger.id)).limit(limit),
    ])
    return { balance, cost: settings.pointsRedeemCost, history }
}

/**
 * Spends the redeem cost on an unused licence. The lock on the user row makes two requests take
 * turns, so the second sees the first's deduction, and a request repeating a key gets the first one's answer.
 */
export async function redeemPoints(db: Db, userId: string, idempotencyKey: string): Promise<PointsRedemption> {
    return db.transaction(async tx => {
        await lockUsers(tx, [userId])
        const [earlier] = await tx.select({ id: pointsLedger.id, userId: pointsLedger.userId, licenceId: pointsLedger.licenceId })
            .from(pointsLedger).where(eq(pointsLedger.idempotencyKey, idempotencyKey))
        if (earlier) {
            if (earlier.userId !== userId || !earlier.licenceId)
                throw fail("CONFLICT", "REDEMPTION_REPEATED")
            return { balance: await pointsBalance(tx, userId, earlier.id), licenceId: earlier.licenceId }
        }
        const { pointsRedeemCost: cost } = await billingSettings(tx)
        const balance = await pointsBalance(tx, userId)
        if (balance < cost) {
            const needed = cost - balance
            throw fail("FORBIDDEN", NOT_ENOUGH_POINTS, { count: needed })
        }
        const [licence] = await mintLicences(tx, { holderId: userId, source: "points", days: LICENCE_DAYS })
        await tx.insert(pointsLedger).values({ userId, delta: -cost, reason: "redeem", licenceId: licence!.id, idempotencyKey })
        await alertsChanged(tx, userId)
        return { balance: balance - cost, licenceId: licence!.id }
    })
}

/** An admin's correction, in either direction. The note says why and is kept with the row and in the audit log. */
export async function adjustPoints(db: Db, actorId: string, { userId, delta, note }: { userId: string; delta: number; note: string }) {
    return db.transaction(async tx => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
        if (!user)
            throw fail("NOT_FOUND", "USER_NOT_FOUND")
        await tx.insert(pointsLedger).values({ userId, delta, reason: "admin", note, createdBy: actorId })
        const balance = await pointsBalance(tx, userId)
        await alertsChanged(tx, userId)
        await audit(tx, { actorId, action: "admin.billing.adjust_points", targetType: "user", targetId: userId, meta: { delta, note, balance } })
        return { balance }
    })
}

const adminPointsHistory = (db: Reader, userId: string) => db.select({
    id: pointsLedger.id, delta: pointsLedger.delta, reason: pointsLedger.reason, createdAt: pointsLedger.createdAt,
    note: pointsLedger.note, createdBy: users.username,
}).from(pointsLedger).leftJoin(users, eq(users.id, pointsLedger.createdBy))
    .where(eq(pointsLedger.userId, userId)).orderBy(desc(pointsLedger.id)).limit(100)

/** One player's licences and points, for the admin's page about them. */
export async function userLicences(db: Reader, userId: string): Promise<UserLicences> {
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId))
    if (!user)
        throw fail("NOT_FOUND", "USER_NOT_FOUND")
    const [licences, balance, history] = await Promise.all([adminLicences(db, licencesOf(userId)), pointsBalance(db, userId), adminPointsHistory(db, userId)])
    return { licences, points: { balance, history } }
}
