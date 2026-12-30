import { and, desc, eq, inArray, lt, type SQL } from "drizzle-orm"
import { LICENCE_DAYS, type AdminPurchase, type Purchase, type PurchaseStatus, type RecordPurchase } from "@gge/contracts"
import { insertNotification, licences, pointsLedger, purchases, users, type Db } from "@gge/db"
import { audit } from "./audit.ts"
import { adminLicences, cancelUnstarted, mintLicences, withLicences, type Tx } from "./licences.ts"
import { billingSettings } from "./points.ts"
import { alertsChanged } from "./realtime.ts"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">

/**
 * Delivers a paid purchase once: its licences and the points it earns, and tells the buyer. The
 * lock on the purchase row makes callers take turns, and `fulfilled_at` tells each later one that nothing is left to
 * do. Returns whether this call did the delivering.
 * The lock is `no key update`, here and in a refund, because someone using one of its licences needs to share-lock the
 * purchase while holding the licence: under `for update` they and a refund would wait on each other.
 */
export async function fulfil(tx: Tx, purchaseId: string, now = new Date()) {
    const [purchase] = await tx.select().from(purchases).where(eq(purchases.id, purchaseId)).for("no key update")
    if (!purchase)
        throw new Error(`No purchase ${purchaseId} to fulfil`)
    if (purchase.fulfilledAt)
        return false
    if (purchase.status !== "paid")
        throw new Error(`Purchase ${purchaseId} is ${purchase.status}, so it can't be fulfilled`)
    if (!purchase.buyerId)
        throw new Error(`Purchase ${purchaseId} has no buyer left to fulfil it for`)
    await mintLicences(tx, { holderId: purchase.buyerId, source: "purchase", days: purchase.days, count: purchase.seats, purchaseId })
    if (purchase.points > 0)
        await tx.insert(pointsLedger).values({ userId: purchase.buyerId, delta: purchase.points, reason: "purchase", purchaseId })
    await alertsChanged(tx, purchase.buyerId)
    await tx.update(purchases).set({ fulfilledAt: now }).where(eq(purchases.id, purchaseId))
    await insertNotification(tx, {
        userId: purchase.buyerId, kind: "purchase_completed", dedupKey: `purchase_completed:${purchaseId}`,
        data: { seats: purchase.seats, points: purchase.points },
    })
    return true
}

/** A purchase as its buyer sees it. */
export const purchaseColumns = {
    id: purchases.id, quantity: purchases.seats, days: purchases.days, points: purchases.points,
    amountMinor: purchases.amountMinor, currency: purchases.currency, status: purchases.status, createdAt: purchases.createdAt, paidAt: purchases.paidAt,
}
const newestFirst = [desc(purchases.createdAt), desc(purchases.id)]

/** What the player bought, newest first. */
export const myPurchases = (db: Reader, userId: string): Promise<Purchase[]> =>
    db.select(purchaseColumns).from(purchases).where(eq(purchases.buyerId, userId)).orderBy(...newestFirst).limit(200)

async function adminPurchases(db: Reader, where: SQL | undefined, limit: number): Promise<AdminPurchase[]> {
    const rows = await db.select({
        ...purchaseColumns, buyerId: purchases.buyerId, provider: purchases.provider, providerRef: purchases.providerRef,
        note: purchases.note, recordedById: purchases.recordedBy, fulfilledAt: purchases.fulfilledAt,
    }).from(purchases).where(where).orderBy(...newestFirst).limit(limit)
    if (!rows.length)
        return []
    const userIds = [...new Set(rows.flatMap(r => [r.buyerId, r.recordedById]).filter(id => id !== null))]
    const [names, sold] = await Promise.all([
        userIds.length ? db.select({ id: users.id, username: users.username }).from(users).where(inArray(users.id, userIds)) : [],
        adminLicences(db, inArray(licences.purchaseId, rows.map(r => r.id))),
    ])
    const nameOf = new Map(names.map(u => [u.id, u.username]))
    const licencesOf = Map.groupBy(sold, licence => licence.purchaseId)
    return rows.map(({ recordedById, ...row }) => ({
        ...row,
        buyer: row.buyerId ? nameOf.get(row.buyerId) ?? null : null,
        recordedBy: recordedById ? nameOf.get(recordedById) ?? null : null,
        licences: licencesOf.get(row.id) ?? [],
    }))
}

export const listPurchases = (db: Reader, { userId, status, before, limit }: { userId?: string; status?: PurchaseStatus; before?: Date; limit: number }) =>
    adminPurchases(db, and(
        userId ? eq(purchases.buyerId, userId) : undefined,
        status ? eq(purchases.status, status) : undefined,
        before ? lt(purchases.createdAt, before) : undefined,
    ), limit)

const onePurchase = async (db: Reader, id: string) => (await adminPurchases(db, eq(purchases.id, id), 1))[0]!

/** A sale made outside the app: recorded as paid and delivered in the same transaction. Works while billing is off. */
export async function recordPurchase(db: Db, actorId: string, input: RecordPurchase, now = new Date()) {
    const id = await db.transaction(async tx => {
        const [buyer] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId))
        if (!buyer)
            throw fail("NOT_FOUND", "USER_NOT_FOUND")
        const { licencePoints } = await billingSettings(tx)
        const [purchase] = await tx.insert(purchases).values({
            buyerId: buyer.id, seats: input.quantity, days: LICENCE_DAYS, points: input.quantity * licencePoints,
            amountMinor: input.amountMinor ?? null, currency: input.currency ?? null,
            provider: "manual", status: "paid", paidAt: now, recordedBy: actorId, note: input.note || null,
        }).returning({ id: purchases.id })
        await fulfil(tx, purchase!.id, now)
        await audit(tx, {
            actorId, action: "admin.billing.record_purchase", targetType: "purchase", targetId: purchase!.id,
            meta: { userId: buyer.id, quantity: input.quantity, amountMinor: input.amountMinor ?? null, currency: input.currency ?? null },
        })
        return purchase!.id
    })
    return onePurchase(db, id)
}

/**
 * Marks a paid purchase refunded, cancels its licences whose time hasn't started, and takes back the points it earned,
 * which may leave the buyer below zero. A licence whose time has started keeps it. A repeat changes nothing.
 */
export async function markRefunded(db: Db, actorId: string, purchaseId: string, now = new Date()) {
    await db.transaction(async tx => {
        const [purchase] = await tx.select({ status: purchases.status, buyerId: purchases.buyerId }).from(purchases).where(eq(purchases.id, purchaseId)).for("no key update")
        if (!purchase)
            throw fail("NOT_FOUND", "PURCHASE_NOT_FOUND")
        if (purchase.status === "refunded")
            return
        if (purchase.status !== "paid")
            throw fail("CONFLICT", "PURCHASE_NOT_PAID")
        await tx.update(purchases).set({ status: "refunded" }).where(eq(purchases.id, purchaseId))
        // The buyer is locked with the players who used the licences, because the points row below needs their row too.
        const cancelled = await withLicences(tx, eq(licences.purchaseId, purchaseId), purchase.buyerId ? [purchase.buyerId] : [], (tx, rows) => cancelUnstarted(tx, rows, now))
        const [earned] = await tx.select({ userId: pointsLedger.userId, delta: pointsLedger.delta }).from(pointsLedger)
            .where(and(eq(pointsLedger.purchaseId, purchaseId), eq(pointsLedger.reason, "purchase")))
        if (earned) {
            await tx.insert(pointsLedger).values({ userId: earned.userId, delta: -earned.delta, reason: "refund", purchaseId, createdBy: actorId })
            await alertsChanged(tx, earned.userId)
        }
        await audit(tx, {
            actorId, action: "admin.billing.refund", targetType: "purchase", targetId: purchaseId,
            meta: { licencesCancelled: cancelled, pointsTakenBack: earned?.delta ?? 0 },
        })
    })
    return onePurchase(db, purchaseId)
}
