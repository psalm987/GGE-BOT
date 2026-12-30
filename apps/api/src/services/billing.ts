import { and, asc, count, eq, isNotNull, notExists, sql } from "drizzle-orm"
import { BILLING_NOT_LIVE, BILLING_NOT_READY, BillingSettings, PAYSTACK_NOT_CONFIGURED, type BillingRequirement, type BillingStatus } from "@gge/contracts"
import { appSettings, billedColumn, isBilled, isBillingLive, licences, loadStanding, ownerColumns, users, type Db } from "@gge/db"
import type { Env } from "../env.ts"
import { audit } from "./audit.ts"
import { grantGoLive } from "./licences.ts"
import { billingSettings } from "./points.ts"
import { alertsChanged } from "./realtime.ts"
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

/** Players reach nothing in billing until it is live and covers them. An admin gets through, to try it out first. */
export async function requireBillingLive(db: Reader, user: { id: string; role: "user" | "admin" }) {
    if (user.role !== "admin" && !await isBilled(db, user.id))
        throw fail("FORBIDDEN", BILLING_NOT_LIVE)
}

/** Users a go-live gives a trial to: covered by billing, active, email confirmed, and never had one. */
const owedTrial = (db: Reader) => and(
    eq(users.status, "active"), billedColumn, isNotNull(users.emailVerifiedAt),
    notExists(db.select({ one: sql`1` }).from(licences).where(and(eq(licences.holderId, users.id), eq(licences.source, "trial")))),
)

const hasPaystackKey = (env: Env) => /^sk_(test|live)_./.test(env.PAYSTACK_SECRET_KEY ?? "")

/** What stops billing from being turned on. The database doesn't check every setting, so each is checked here. */
async function missingForBilling(db: Reader, env: Env): Promise<BillingRequirement[]> {
    const settings = await billingSettings(db)
    const invalid = new Set(BillingSettings.safeParse(settings).error?.issues.map(issue => issue.path[0]))
    const isPrice = (key: unknown) => key === "licencePriceMinor" || key === "licenceCurrency"
    return [
        ...(hasPaystackKey(env) ? [] : ["paystackKey" as const]),
        ...(settings.licencePriceMinor === null || settings.licenceCurrency === null || [...invalid].some(isPrice) ? ["price" as const] : []),
        ...([...invalid].some(key => !isPrice(key)) ? ["settings" as const] : []),
    ]
}

export async function billingStatus(db: Reader, env: Env): Promise<BillingStatus> {
    const [billingLive, [owed], missing] = await Promise.all([isBillingLive(db), db.select({ n: count() }).from(users).where(owedTrial(db)), missingForBilling(db, env)])
    const paystackConfigured = hasPaystackKey(env)
    return { billingLive, missing, paystackConfigured, paystackMode: paystackConfigured ? env.PAYSTACK_SECRET_KEY!.startsWith("sk_test_") ? "test" : "live" : null, usersGettingTrial: owed!.n }
}

/**
 * Turns billing on or off for one user while it is live. On, their accounts that may run get time first, as in goLive. Off,
 * users.max_bots decides again and their licences stay. Does nothing when it already is as asked.
 */
export async function setUserBilling(db: Db, actorId: string, userId: string, billed: boolean) {
    await db.transaction(async tx => {
        if (!await billingLiveForTrial(tx))
            throw fail("PRECONDITION_FAILED", BILLING_NOT_LIVE)
        const [user] = await tx.select({ ...ownerColumns, status: users.status, verified: sql<boolean>`${users.emailVerifiedAt} is not null` }).from(users)
            .where(eq(users.id, userId)).for("update")
        if (!user)
            throw fail("NOT_FOUND", "USER_NOT_FOUND")
        if (user.billed === billed)
            return
        const now = new Date()
        const before = await loadStanding(tx, [user], now)
        // Null follows the role, so a later change of role changes it too.
        await tx.update(users).set({ billing: billed === (user.role === "user") ? null : billed, updatedAt: now }).where(eq(users.id, userId))
        const granted = billed && user.status === "active" ? await grantGoLive(tx, [{ ...user, billed }], before, now) : { trials: 0, gifts: 0 }
        await alertsChanged(tx, userId)
        await audit(tx, { actorId, action: "admin.user.billing", targetType: "user", targetId: userId, meta: { billed, trialsGranted: granted.trials, accountsKeptRunning: granted.gifts } })
    })
}

const setSwitch = (tx: Pick<Db, "insert">, billingLive: boolean) => tx.insert(appSettings).values({ id: 1, billingLive })
    .onConflictDoUpdate({ target: appSettings.id, set: { billingLive, updatedAt: new Date() } })

/**
 * Makes game accounts need a licence. Every account that may run at that moment gets time in the same transaction, so no
 * bot stops: see grantGoLive. Refused until the key, the price and the other settings are valid. Does nothing when billing is already live.
 */
export async function goLive(db: Db, env: Env, actorId: string) {
    if (!hasPaystackKey(env))
        throw fail("PRECONDITION_FAILED", PAYSTACK_NOT_CONFIGURED)
    await db.transaction(async tx => {
        await tx.insert(appSettings).values({ id: 1 }).onConflictDoNothing()
        // First, so a player confirming their email waits here or this waits for them (see billingLiveForTrial).
        const [settings] = await tx.select({ billingLive: appSettings.billingLive }).from(appSettings).for("update")
        if (settings!.billingLive)
            return
        if ((await missingForBilling(tx, env)).length)
            throw fail("PRECONDITION_FAILED", BILLING_NOT_READY)
        const now = new Date()
        // Before their accounts are read: one started in between would be missed, and its bot would stop.
        const players = await tx.select({ ...ownerColumns, verified: sql<boolean>`${users.emailVerifiedAt} is not null` }).from(users)
            .where(and(eq(users.status, "active"), billedColumn)).orderBy(asc(users.id)).for("update")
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
