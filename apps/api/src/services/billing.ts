import { and, asc, count, eq, isNotNull, notExists, sql } from "drizzle-orm"
import { BILLING_NOT_LIVE, PAYSTACK_NOT_CONFIGURED, type BillingStatus } from "@gge/contracts"
import { appSettings, isBillingLive, licences, loadStanding, ownerColumns, users, type Db } from "@gge/db"
import type { Env } from "../env.ts"
import { audit } from "./audit.ts"
import { grantGoLive } from "./licences.ts"
import { fail } from "../errors.ts"

type Reader = Pick<Db, "select">

/**
 * The switch, read under a lock that a go-live in flight waits for and that waits for one. A player whose email is
 * confirmed at that moment is then given their trial by this transaction or by the go-live, never by neither.
 */
export async function billingLiveForTrial(tx: Reader) {
    const [settings] = await tx.select({ billingLive: appSettings.billingLive }).from(appSettings).for("share")
    return settings?.billingLive ?? false
}

/** Players reach nothing in billing until it is live. An admin gets through, to try it out first. */
export async function requireBillingLive(db: Reader, role: "user" | "admin") {
    if (role !== "admin" && !await isBillingLive(db))
        throw fail("FORBIDDEN", BILLING_NOT_LIVE)
}

/** Players a go-live gives a trial to: active, email confirmed, and never had one. */
const owedTrial = (db: Reader) => and(
    eq(users.status, "active"), eq(users.role, "user"), isNotNull(users.emailVerifiedAt),
    notExists(db.select({ one: sql`1` }).from(licences).where(and(eq(licences.holderId, users.id), eq(licences.source, "trial")))),
)

export async function billingStatus(db: Reader, env: Env): Promise<BillingStatus> {
    const [billingLive, [owed]] = await Promise.all([isBillingLive(db), db.select({ n: count() }).from(users).where(owedTrial(db))])
    const key = env.PAYSTACK_SECRET_KEY
    return { billingLive, paystackConfigured: !!key, paystackMode: key ? key.startsWith("sk_test_") ? "test" : "live" : null, usersGettingTrial: owed!.n }
}

const setSwitch = (tx: Pick<Db, "insert">, billingLive: boolean) => tx.insert(appSettings).values({ id: 1, billingLive })
    .onConflictDoUpdate({ target: appSettings.id, set: { billingLive, updatedAt: new Date() } })

/**
 * Makes game accounts need a licence. Every account that may run at that moment gets time in the same transaction, so no
 * bot stops: see grantGoLive. Does nothing when billing is already live.
 */
export async function goLive(db: Db, env: Env, actorId: string) {
    if (!env.PAYSTACK_SECRET_KEY)
        throw fail("PRECONDITION_FAILED", PAYSTACK_NOT_CONFIGURED)
    await db.transaction(async tx => {
        await tx.insert(appSettings).values({ id: 1 }).onConflictDoNothing()
        // First, so a player confirming their email waits here or this waits for them (see billingLiveForTrial).
        const [settings] = await tx.select({ billingLive: appSettings.billingLive }).from(appSettings).for("update")
        if (settings!.billingLive)
            return
        const now = new Date()
        // Before their accounts are read: one started in between would be missed, and its bot would stop.
        const players = await tx.select({ ...ownerColumns, verified: sql<boolean>`${users.emailVerifiedAt} is not null` }).from(users)
            .where(and(eq(users.status, "active"), eq(users.role, "user"))).orderBy(asc(users.id)).for("update")
        const before = await loadStanding(tx, players, now)
        await setSwitch(tx, true)
        const { trials, gifts } = await grantGoLive(tx, players, before, now)
        await audit(tx, { actorId, action: "admin.billing.go_live", meta: { trialsGranted: trials, accountsKeptRunning: gifts } })
    })
}

/** Puts every player back on users.max_bots. Licences stay as they are, and time already started runs on. */
export async function backToFree(db: Db, actorId: string) {
    await db.transaction(async tx => {
        await setSwitch(tx, false)
        await audit(tx, { actorId, action: "admin.billing.back_to_free" })
    })
}
