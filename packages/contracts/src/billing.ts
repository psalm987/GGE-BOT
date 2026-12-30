import * as z from "zod"
import { LICENCE_SOURCES, LICENCE_STATES, MAX_LICENCES_PER_PURCHASE } from "./licences.ts"

/** A player called a billing endpoint while app_settings.billing_live is off. */
export const BILLING_NOT_LIVE = "BILLING_NOT_LIVE"
/** Comes with `data.params.count`: how many more points the redemption takes. */
export const NOT_ENOUGH_POINTS = "NOT_ENOUGH_POINTS"
/** Why a licence code was refused: no such code, already entered by someone, or cancelled by an admin or a refund. */
export const CODE_INVALID = "CODE_INVALID"
export const CODE_USED = "CODE_USED"
export const CODE_REVOKED = "CODE_REVOKED"

/** Go-live was asked for on a deployment with no PAYSTACK_SECRET_KEY. */
export const PAYSTACK_NOT_CONFIGURED = "PAYSTACK_NOT_CONFIGURED"
/** Turning billing on while the price or another billing setting is missing or invalid. */
export const BILLING_NOT_READY = "BILLING_NOT_READY"
/** What must be valid before billing can be turned on: the Paystack key, the licence price with its currency, and the other settings. */
export const BILLING_REQUIREMENTS = ["paystackKey", "price", "settings"] as const
export type BillingRequirement = typeof BILLING_REQUIREMENTS[number]
/** A checkout with no Paystack key on the API, or by a player while billing is off. */
export const PAYMENTS_DISABLED = "PAYMENTS_DISABLED"

export const BillingStatus = z.object({
    billingLive: z.boolean(),
    /** The API has a key that looks like a Paystack secret key. */
    paystackConfigured: z.boolean(),
    /** What still has to be put right before billing can be turned on. Empty when it can. */
    missing: z.array(z.enum(BILLING_REQUIREMENTS)),
    /** Whether the key is a test key (sk_test_), which takes no real money; null without a key. */
    paystackMode: z.enum(["test", "live"]).nullable(),
    /** Active, verified players with no trial yet: the ones going live would give one to. */
    usersGettingTrial: z.number().int(),
})
export type BillingStatus = z.infer<typeof BillingStatus>

/** Why a points_ledger row exists. A purchase earns, a redemption spends, a refund takes back what its purchase earned. */
export const POINTS_REASONS = ["purchase", "redeem", "admin", "refund"] as const
export type PointsReason = typeof POINTS_REASONS[number]

export const PointsEntry = z.object({
    id: z.number().int(),
    delta: z.number().int(),
    reason: z.enum(POINTS_REASONS),
    createdAt: z.date(),
})
export type PointsEntry = z.infer<typeof PointsEntry>

/** A player's points and what a licence costs in them. `history` is newest first. */
export const PointsSummary = z.object({
    balance: z.number().int(),
    cost: z.number().int(),
    history: z.array(PointsEntry),
})
export type PointsSummary = z.infer<typeof PointsSummary>

export const PointsRedemption = z.object({
    /** The balance right after this redemption. */
    balance: z.number().int(),
    /** The unused licence it gave. */
    licenceId: z.uuid(),
})
export type PointsRedemption = z.infer<typeof PointsRedemption>

/** The currencies Paystack charges in. */
export const CURRENCIES = ["GHS", "KES", "NGN", "ZAR", "USD"] as const
export const PURCHASE_PROVIDERS = ["manual", "paystack"] as const
export const PURCHASE_STATUSES = ["pending", "paid", "failed", "refunded"] as const
export const PurchaseStatus = z.enum(PURCHASE_STATUSES)
export type PurchaseStatus = z.infer<typeof PurchaseStatus>

const Currency = z.enum(CURRENCIES)
/** Money in the currency's smallest unit (pesewas, kobo, cents). */
const MinorAmount = z.number().int().min(0).max(2_000_000_000)

export const BillingSettings = z.object({
    trialDays: z.number().int().min(1).max(90),
    /** Points a licence costs. */
    pointsRedeemCost: z.number().int().min(1).max(1000),
    /** What one licence costs, null with `licenceCurrency` while licences aren't sold online. Low enough that a full purchase stays a MinorAmount. */
    licencePriceMinor: z.number().int().min(1).max(40_000_000).nullable(),
    licenceCurrency: Currency.nullable(),
    /** Points the buyer earns for each licence. */
    licencePoints: z.number().int().min(0).max(1000),
})
export type BillingSettings = z.infer<typeof BillingSettings>

const Quantity = z.number().int().min(1).max(MAX_LICENCES_PER_PURCHASE)
export const CheckoutInput = z.object({ quantity: Quantity })

/** A sale of `quantity` licences. Its days, points and amount are what they were at the time of buying. */
export const Purchase = z.object({
    id: z.uuid(),
    quantity: z.number().int(),
    /** Of each licence. */
    days: z.number().int(),
    points: z.number().int(),
    amountMinor: z.number().int().nullable(),
    currency: Currency.nullable(),
    status: PurchaseStatus,
    createdAt: z.date(),
    paidAt: z.date().nullable(),
})
export type Purchase = z.infer<typeof Purchase>

/** A licence as admins see it. The names are null once that user or game account is gone. */
export const AdminLicence = z.object({
    id: z.uuid(),
    purchaseId: z.uuid().nullable(),
    source: z.enum(LICENCE_SOURCES),
    state: z.enum(LICENCE_STATES),
    days: z.number().int(),
    code: z.string().nullable(),
    /** Who may use it, or who used it. */
    holder: z.string().nullable(),
    /** The game account it is on. */
    account: z.string().nullable(),
    startsAt: z.date().nullable(),
    endsAt: z.date().nullable(),
    createdAt: z.date(),
    /** The admin who gave it. */
    grantedBy: z.string().nullable(),
    note: z.string().nullable(),
})
export type AdminLicence = z.infer<typeof AdminLicence>

export const AdminPurchase = Purchase.extend({
    /** null once the buyer's account is deleted. */
    buyerId: z.uuid().nullable(),
    buyer: z.string().nullable(),
    provider: z.enum(PURCHASE_PROVIDERS),
    providerRef: z.string().nullable(),
    note: z.string().nullable(),
    /** The admin who recorded a manual purchase. */
    recordedBy: z.string().nullable(),
    /** When the licences and the points were delivered. */
    fulfilledAt: z.date().nullable(),
    licences: z.array(AdminLicence),
})
export type AdminPurchase = z.infer<typeof AdminPurchase>

export const RecordPurchase = z.object({
    userId: z.uuid(),
    quantity: Quantity,
    amountMinor: MinorAmount.optional(),
    currency: Currency.optional(),
    note: z.string().trim().max(500).optional(),
}).refine(input => (input.amountMinor === undefined) === (input.currency === undefined), { path: ["currency"], message: "give an amount and its currency together" })
export type RecordPurchase = z.infer<typeof RecordPurchase>

/** What the Licences page offers the caller. */
export const BillingConfig = z.object({
    /** The general switch. */
    billingLive: z.boolean(),
    /** The caller's game accounts need licences: billing is live and covers them. A player for whom this is false sees no licence, trial or points anywhere. */
    needsLicences: z.boolean(),
    /** Whether the caller can pay online now: Paystack is set up and the caller needs licences, or the caller is an admin trying it out. */
    onlinePayments: z.boolean(),
    /** The price of one licence; null when they aren't sold online, and then the page says to contact support. */
    priceMinor: MinorAmount.nullable(),
    currency: Currency.nullable(),
    /** Points earned for each licence bought. */
    points: z.number().int(),
    /** Points a licence costs. */
    pointsCost: z.number().int(),
})
export type BillingConfig = z.infer<typeof BillingConfig>

/** Where to send the buyer to pay. Paystack sends them back to /plan/return with `reference`. */
export const Checkout = z.object({ authorizationUrl: z.url(), reference: z.string() })
export type Checkout = z.infer<typeof Checkout>

/** A purchase paid online, as Paystack last reported it, and what it gave once delivered. */
export const PaymentOutcome = z.object({
    status: PurchaseStatus,
    /** null until the purchase is delivered. */
    delivered: z.object({ licences: z.number().int(), points: z.number().int() }).nullable(),
})
export type PaymentOutcome = z.infer<typeof PaymentOutcome>

export const AdminPointsEntry = PointsEntry.extend({ note: z.string().nullable(), createdBy: z.string().nullable() })
export type AdminPointsEntry = z.infer<typeof AdminPointsEntry>

/** One player's licences and points, for the admin's page about them. */
export const UserLicences = z.object({
    /** Those they hold, used or bought, newest first. */
    licences: z.array(AdminLicence),
    points: z.object({ balance: z.number().int(), history: z.array(AdminPointsEntry) }),
})
export type UserLicences = z.infer<typeof UserLicences>

export const GiveLicences = z.object({
    userId: z.uuid(),
    count: Quantity,
    days: z.number().int().min(1).max(366),
    note: z.string().trim().min(3).max(500),
})
export type GiveLicences = z.infer<typeof GiveLicences>
