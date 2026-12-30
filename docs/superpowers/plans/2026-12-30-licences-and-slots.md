# Licences and Account Slots Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking. Run one agent at a time: this Mac overloads with parallel agents.

**Goal:** Replace the Basic and Team plans with licences, so one login can run several game accounts, each for 28 days per licence.

**Architecture:** One `licences` row holds a licence for its whole life, and paid time belongs to a player's game login (a hash of server and name). A shared loader in `@gge/db` tells the API and the runner which accounts have time. Everything stays behind `app_settings.billing_live`, which is off. Tasks 1 to 4 add new pieces beside the old ones, Task 5 switches over, and Task 9 deletes what is left.

**Tech Stack:** TypeScript, Drizzle on Postgres, oRPC, Fastify, React with antd, Astro docs, Vitest.

**Spec:** [2026-12-30-licences-and-slots-design.md](../specs/2026-12-30-licences-and-slots-design.md). Read it first; it holds every rule this plan refers to. The website release and the legal text are already in PR #162, so they aren't here.

---

## Before you start

- Branch `feat/licences` from `refactor/monorepo`, in a worktree. Never merge or open a pull request into `main`.
- `pnpm install --frozen-lockfile`. API and runner tests start their own Postgres through `@gge/db/testing`.
- Commands used below, from the repo root:
  - One API test file: `pnpm --filter @gge/api exec vitest run test/licences.test.ts`
  - Same shape for `@gge/runner`, `@gge/contracts` and `@gge/client`.
  - Types: `pnpm typecheck`. Lint: `pnpm lint`.
- Code uses the spelling `licence`, as the player-facing text does.
- [ ] **Count what exists in production, read-only.** With the Grafana SQL access, count rows in `plan_periods`, `license_codes`, `purchases` and `points_ledger`, and users with `max_bots > 1` or `max_bots_override` set. Write the numbers in the pull request. If any player has cover left, check their converted licence after Task 2's test.

## Files

| File | Change |
|---|---|
| `packages/contracts/src/licences.ts` | Create: constants, states, cover, schemas |
| `packages/contracts/src/entitlement.ts` | Modify: accept a set of covered accounts |
| `packages/contracts/src/plans.ts` | Delete in Task 9 |
| `packages/db/src/schema.ts`, `packages/db/drizzle/0052_licences.sql` | Modify, create |
| `packages/db/src/licences.ts` | Create: `gameLoginHash`, `loadStanding`, `recordSignIn` |
| `packages/db/src/plans.ts` | Keep only `isBillingLive`, moved to `licences.ts`; delete in Task 9 |
| `apps/api/src/services/licences.ts` | Create: mint, use, code, release, cancel, end, give |
| `apps/api/src/services/licence-expiry.ts` | Create in Task 6, replacing `plan-expiry.ts` |
| `apps/api/src/services/{accounts,billing,payments,purchases,points,alerts,data-export}.ts` | Modify |
| `apps/api/src/services/{plans,codes,plan-admin}.ts` | Delete in Task 5 |
| `apps/runner/src/{plan,specs,proxies,store,supervisor}.ts` | Modify; `plan.ts` is deleted in Task 5 |
| `apps/client/src/pages/{Plan,PlanReturn}.tsx`, `components/plan/*`, `components/AccountCard.tsx` | Modify |
| `apps/admin/src/pages/Billing.tsx`, `components/UserPlanPanel.tsx` | Modify |

---

### Task 1: Licence states and entitlement in contracts

**Files:** create `packages/contracts/src/licences.ts` and `test/licences.test.ts`; modify `src/entitlement.ts`, `src/index.ts`, `test/entitlement.test.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, test } from "vitest"
import { coverOf, licenceState, nextLicenceChange } from "../src/licences.ts"

const now = new Date("2027-01-10T00:00:00Z")
const day = (n: number) => new Date(now.getTime() + n * 86_400_000)
const licence = (over = {}) => ({ source: "purchase" as const, usedAt: day(-1), startsAt: null, endsAt: null, revokedAt: null, ...over })

describe("licenceState", () => {
    test.each([
        ["unused", { usedAt: null }],
        ["waiting", {}],
        ["queued", { startsAt: day(1), endsAt: day(29) }],
        ["running", { startsAt: now, endsAt: day(28) }],
        ["ended", { startsAt: day(-28), endsAt: now }],
        ["cancelled", { startsAt: day(-1), endsAt: day(27), revokedAt: now }],
    ])("%s", (state, over) => expect(licenceState(licence(over), now)).toBe(state))
})

describe("coverOf", () => {
    test("runs to the end of the last licence queued without a gap", () => {
        const cover = coverOf([licence({ startsAt: day(-1), endsAt: day(27) }), licence({ startsAt: day(27), endsAt: day(55) })], now)
        expect(cover).toEqual({ waiting: false, endsAt: day(55), isTrial: false })
    })
    test("waits before the first sign-in", () => expect(coverOf([licence()], now)).toEqual({ waiting: true }))
    test("is null once time has ended, or the only licence is cancelled", () => {
        expect(coverOf([licence({ startsAt: day(-28), endsAt: now })], now)).toBeNull()
        expect(coverOf([licence({ revokedAt: now })], now)).toBeNull()
    })
})

test("the next change is the nearest start or end still to come", () =>
    expect(nextLicenceChange([licence({ startsAt: day(-1), endsAt: day(27) }), licence({ startsAt: day(27), endsAt: day(55) })], now)).toEqual(day(27)))
```

In `entitlement.test.ts` add:

```ts
test("with billing live, exactly the covered accounts run, however old they are", () =>
    expect(entitledAccountIds({ role: "user", maxBots: 1, covered: new Set(["b", "c"]) }, [account("a"), account("b"), account("c")])).toEqual(new Set(["b", "c"])))
test("an admin runs everything without cover", () =>
    expect(entitledAccountIds({ role: "admin", maxBots: 0, covered: new Set() }, [account("a")])).toEqual(new Set(["a"])))
```

Use the file's own account helper; add one named `account(id)` if it has none.

- [ ] **Step 2: Run them.** `pnpm --filter @gge/contracts exec vitest run test/licences.test.ts test/entitlement.test.ts`. Expected: FAIL, `licences.ts` not found.

- [ ] **Step 3: Implement `licences.ts`**

```ts
import * as z from "zod"

export const LICENCE_DAYS = 28
export const MAX_LICENCES_PER_PURCHASE = 50
/** Game accounts one login may hold while billing is live, licensed or not. Event twins with a main don't count. */
export const MAX_ACCOUNTS = 50

export const LICENCE_SOURCES = ["purchase", "points", "trial", "admin"] as const
export type LicenceSource = typeof LICENCE_SOURCES[number]
export const LICENCE_STATES = ["unused", "waiting", "queued", "running", "ended", "cancelled"] as const
export type LicenceState = typeof LICENCE_STATES[number]

export const NO_LICENCE = "NO_LICENCE"
export const LICENCE_WAITING = "LICENCE_WAITING"
export const LICENCE_USED = "LICENCE_USED"
export const LICENCE_CANCELLED = "LICENCE_CANCELLED"
export const ACCOUNT_LICENSED = "ACCOUNT_LICENSED"
export const ACCOUNT_LIMIT = "ACCOUNT_LIMIT"

export type LicenceTimes = { source: LicenceSource; usedAt: Date | null; startsAt: Date | null; endsAt: Date | null; revokedAt: Date | null }

export function licenceState({ usedAt, startsAt, endsAt, revokedAt }: LicenceTimes, now: Date): LicenceState {
    if (revokedAt) return "cancelled"
    if (!usedAt) return "unused"
    if (!startsAt || !endsAt) return "waiting"
    if (startsAt > now) return "queued"
    return endsAt > now ? "running" : "ended"
}

/** The time one game login has: until when, counting licences queued behind the running one, or waiting for the first sign-in. */
export const Cover = z.discriminatedUnion("waiting", [
    z.object({ waiting: z.literal(true) }),
    z.object({ waiting: z.literal(false), endsAt: z.date(), isTrial: z.boolean() }),
])
export type Cover = z.infer<typeof Cover>

/** `licences` are those of one player on one game login. */
export function coverOf(licences: LicenceTimes[], now: Date): Cover | null {
    const running = licences.find(l => licenceState(l, now) === "running")
    if (!running)
        return licences.some(l => licenceState(l, now) === "waiting") ? { waiting: true } : null
    let end = running.endsAt!
    const queued = licences.filter(l => licenceState(l, now) === "queued").sort((a, b) => a.startsAt!.getTime() - b.startsAt!.getTime())
    for (const next of queued)
        if (next.startsAt! <= end && next.endsAt! > end)
            end = next.endsAt!
    return { waiting: false, endsAt: end, isTrial: running.source === "trial" }
}

export function nextLicenceChange(licences: LicenceTimes[], now: Date): Date | null {
    const edges = licences.filter(l => !l.revokedAt).flatMap(l => [l.startsAt, l.endsAt]).filter(at => at !== null && at > now) as Date[]
    return edges.length ? new Date(Math.min(...edges.map(at => at.getTime()))) : null
}

/** A licence as a player sees it. `accountId` is the game account it is on, when the caller used it and still has that account. */
export const Licence = z.object({
    id: z.uuid(),
    source: z.enum(LICENCE_SOURCES),
    state: z.enum(LICENCE_STATES),
    days: z.number().int(),
    /** Whether the caller may use it now. */
    mine: z.boolean(),
    /** Only for the buyer, while it still works. */
    code: z.string().nullable(),
    accountId: z.uuid().nullable(),
    /** Who used it, for a buyer who gave it away. */
    usedBy: z.string().nullable(),
    startsAt: z.date().nullable(),
    endsAt: z.date().nullable(),
    createdAt: z.date(),
})
export type Licence = z.infer<typeof Licence>
```

In `entitlement.ts`, `PlanOwner` gains `covered?: ReadonlySet<string> | null` with the comment "The accounts with time, while billing is live; null or absent while it is off." In `entitledAccountIds`, after the admin line:

```ts
    if (owner.covered)
        return new Set(accounts.filter(a => owner.covered!.has(a.id)).map(a => a.id))
```

Export the new file from `index.ts`.

- [ ] **Step 4: Run the tests and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(contracts): licence states and cover per game account`

---

### Task 2: Tables and migration

**Files:** modify `packages/db/src/schema.ts`; create `packages/db/drizzle/0052_licences.sql` (by `drizzle-kit`) and `apps/api/test/licences-migration.test.ts`.

- [ ] **Step 1: Add to `schema.ts`,** after `trialGameAccounts`. The old tables stay until Task 9.

```ts
/** One licence for its whole life. Its state is never stored: see licenceState in @gge/contracts. */
export const licences = pgTable("licences", {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Who may use it: the buyer or the player given it, then whoever enters its code. */
    holderId: uuid("holder_id").references(() => users.id, { onDelete: "set null" }),
    source: text("source", { enum: LICENCE_SOURCES }).notNull(),
    purchaseId: uuid("purchase_id").references(() => purchases.id, { onDelete: "cascade" }),
    days: integer("days").notNull(),
    /** Null for one that can't be given away. */
    code: text("code").unique(),
    /** When someone entered the code. Never cleared, so a code works once even if the licence goes back to unused. */
    codeUsedAt: timestamp("code_used_at", { withTimezone: true }),
    usedBy: uuid("used_by").references(() => users.id, { onDelete: "set null" }),
    usedAt: timestamp("used_at", { withTimezone: true }),
    /** gameLoginHash of the account it is on. */
    accountHash: text("account_hash"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "set null" }),
    note: text("note"),
    reminded7At: timestamp("reminded_7_at", { withTimezone: true }),
    reminded1At: timestamp("reminded_1_at", { withTimezone: true }),
    endedNoticeAt: timestamp("ended_notice_at", { withTimezone: true }),
    createdAt: createdAt(),
}, t => [
    check("licences_source_valid", sql`${t.source} in (${quoted(LICENCE_SOURCES)})`),
    check("licences_days_valid", sql`${t.days} >= 1`),
    check("licences_times", sql`(${t.startsAt} is null) = (${t.endsAt} is null) and (${t.endsAt} is null or ${t.endsAt} > ${t.startsAt})`),
    check("licences_started_is_used", sql`${t.startsAt} is null or ${t.usedAt} is not null`),
    uniqueIndex("licences_one_trial").on(t.holderId).where(sql`${t.source} = 'trial'`),
    uniqueIndex("licences_one_waiting").on(t.usedBy, t.accountHash).where(sql`${t.usedAt} is not null and ${t.startsAt} is null and ${t.revokedAt} is null`),
    index("licences_holder").on(t.holderId),
    index("licences_cover").on(t.usedBy, t.accountHash, t.endsAt),
    index("licences_purchase").on(t.purchaseId),
])

/** Game logins the bot has signed in to for a player, so a licence knows whether its time may start at once. */
export const gameSignIns = pgTable("game_sign_ins", {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    accountHash: text("account_hash").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.userId, t.accountHash] })])
```

Also: `purchases.packageId` loses `.notNull()`; `pointsLedger` gains `licenceId: uuid("licence_id").references(() => licences.id, { onDelete: "set null" })`; `appSettings` gains `licencePriceMinor` (integer, nullable), `licenceCurrency` (text, `CURRENCIES`, nullable) and `licencePoints` (integer, not null, default 1), with a check that price and currency are set together.

- [ ] **Step 2: Generate.** `pnpm --filter @gge/db generate --name licences`. Expected: `0052_licences.sql` with creates and alters only, and no `DROP TABLE` or `DROP COLUMN`.

- [ ] **Step 3: Write the failing migration test.** Follow `attack-pace-migration.test.ts`: insert old rows, then run only the statements after the line `-- convert`. Empty `users`, `licences`, `plan_periods`, `license_codes`, `purchases` and `game_sign_ins` in a `beforeEach`, because each test replays the whole block. Insert the old rows with raw SQL, not Drizzle: this file outlives the old tables in `schema.ts` (Task 9). Cases, one `test` each:
  - Cover of 3.5 days left across two periods becomes one unused `admin` licence of 4 days with a note.
  - A trial that ended last week becomes an `ended` trial licence with a null `account_hash`, and inserting a second trial for that player fails on `licences_one_trial`.
  - A running trial gives both an ended trial licence and an `admin` licence for the days left.
  - An unredeemed code keeps its code and is unused, held by the buyer. A redeemed one is cancelled with `code_used_at` set. A revoked one is cancelled.
  - A `bot_runs` row with `logged_in_at` gives one `game_sign_ins` row whose hash equals `trialAccountHash({ serverId, name })`, including for a name with capitals.

- [ ] **Step 4: Run it.** Expected: FAIL, no rows converted.

- [ ] **Step 5: Append to the migration**

```sql
--> statement-breakpoint
CREATE TRIGGER licences_notify_desired AFTER INSERT OR UPDATE OR DELETE ON licences
    FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
--> statement-breakpoint
-- Before the row goes: the foreign key clears used_by, and after that these rows can't be found.
CREATE FUNCTION gge_forget_licences() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE licences SET revoked_at = now() WHERE used_by = OLD.id AND starts_at IS NULL AND revoked_at IS NULL;
    UPDATE licences SET account_hash = NULL WHERE used_by = OLD.id;
    RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER users_forget_licences BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION gge_forget_licences();
--> statement-breakpoint
-- convert
INSERT INTO licences (holder_id, source, days, note)
SELECT user_id, 'admin', ceil(sum(extract(epoch FROM ends_at - greatest(starts_at, now()))) / 86400)::int, 'Time left on the old plan'
FROM plan_periods WHERE ends_at > now() GROUP BY user_id;
--> statement-breakpoint
INSERT INTO licences (holder_id, source, days, used_by, used_at, starts_at, ends_at, ended_notice_at)
SELECT user_id, 'trial', greatest(1, round(extract(epoch FROM ends_at - starts_at) / 86400))::int, user_id, created_at,
    least(starts_at, now() - interval '1 second'), least(ends_at, now()), now()
FROM plan_periods WHERE source = 'trial';
--> statement-breakpoint
INSERT INTO licences (holder_id, source, purchase_id, days, code, code_used_at, revoked_at, created_at)
SELECT p.buyer_id, 'purchase', c.purchase_id, c.days, c.code, c.redeemed_at, coalesce(c.revoked_at, c.redeemed_at), c.created_at
FROM license_codes c JOIN purchases p ON p.id = c.purchase_id;
--> statement-breakpoint
INSERT INTO game_sign_ins (user_id, account_hash, first_at)
SELECT a.owner_id, encode(sha256(convert_to(a.server_id || ':' || lower(a.name), 'UTF8')), 'hex'), min(r.logged_in_at)
FROM bot_runs r JOIN game_accounts a ON a.id = r.account_id WHERE r.logged_in_at IS NOT NULL
GROUP BY 1, 2;
```

`sha256(bytea)` is built into Postgres 11 and later, so no extension is needed.

- [ ] **Step 6: Run the migration test, then `pnpm --filter @gge/api test`.** Expected: PASS. The harness truncates `users` with cascade, which clears `licences` too; the trigger doesn't fire on `TRUNCATE`.
- [ ] **Step 7: Commit** `feat(db): licences table, and old plan time converted into it`

---

### Task 3: Shared loader and sign-in in `@gge/db`

**Files:** create `packages/db/src/licences.ts` and `apps/api/test/licence-standing.test.ts` (this package has no test setup of its own); modify `packages/db/src/index.ts`, `apps/api/src/services/trial-guard.ts`.

- [ ] **Step 1: Write failing tests** against the API harness's database:
  - `loadStanding` with billing off: the oldest `max_bots` accounts are entitled, `cover` is empty, and `licences` isn't read.
  - Billing live: a covered account and its event twin are both entitled; an uncovered older one isn't.
  - Two players with the same game login (one main, one twin) don't share cover.
  - `nextChange` is the nearest licence edge across the player's accounts.
  - `recordSignIn` starts a waiting licence once: a second call changes neither `starts_at` nor `ends_at`.
  - `recordSignIn` for a trial sends one `trial_started` notification with its end; for other sources it sends none.
  - `recordSignIn` with billing off remembers the sign-in, but starts no time and sends nothing.

- [ ] **Step 2: Run.** Expected: FAIL, module not found.

- [ ] **Step 3: Implement**

```ts
import { createHash } from "node:crypto"
import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm"
import { coverOf, entitledAccountIds, nextLicenceChange, twinMainIds, type Cover, type LicenceTimes } from "@gge/contracts"
import { insertNotification } from "./notifications.ts"
import { gameAccounts, gameSignIns, licences, users } from "./schema.ts"
import { isBillingLive } from "./plans.ts"
import type { Db } from "./index.ts"

type Reader = Pick<Db, "select">
type Tx = Pick<Db, "select" | "insert" | "update">
export type GameLogin = { serverId: number; name: string }

/** One game account in the game. A main and its event twin share it. */
export const gameLoginHash = ({ serverId, name }: GameLogin) =>
    createHash("sha256").update(`${serverId}:${name.toLowerCase()}`).digest("hex")

export const ownerColumns = { id: users.id, role: users.role, maxBots: users.maxBots }
export type OwnerRow = { id: string; role: "user" | "admin"; maxBots: number }

const accountColumns = {
    ownerId: gameAccounts.ownerId, id: gameAccounts.id, serverId: gameAccounts.serverId, name: gameAccounts.name,
    externalEvent: gameAccounts.externalEvent, createdAt: gameAccounts.createdAt, desiredState: gameAccounts.desiredState, proxyId: gameAccounts.proxyId,
}

/**
 * Where these owners' accounts stand at `now`: which may run, the main of each event twin, and the time each has.
 * While billing is off, users.max_bots decides and no licence is read.
 */
export async function loadStanding(db: Reader, owners: OwnerRow[], now: Date) {
    const entitled = new Set<string>()
    const mainOf = new Map<string, string>()
    const cover = new Map<string, Cover>()
    const nextChange = new Map<string, Date>()
    const billingLive = await isBillingLive(db)
    if (!owners.length)
        return { billingLive, accounts: [], entitled, mainOf, cover, nextChange }
    const ids = owners.map(o => o.id)
    const [accounts, used] = await Promise.all([
        db.select(accountColumns).from(gameAccounts).where(inArray(gameAccounts.ownerId, ids)),
        billingLive ? db.select().from(licences).where(and(
            inArray(licences.usedBy, ids), isNull(licences.revokedAt), isNotNull(licences.usedAt),
            or(isNull(licences.endsAt), gt(licences.endsAt, now)))) : [],
    ])
    const byLogin = Map.groupBy(used, l => `${l.usedBy}:${l.accountHash}`)
    const mine = Map.groupBy(accounts, a => a.ownerId)
    for (const owner of owners) {
        const own = mine.get(owner.id) ?? []
        for (const account of own) {
            const held: LicenceTimes[] = byLogin.get(`${owner.id}:${gameLoginHash(account)}`) ?? []
            const has = coverOf(held, now)
            if (has)
                cover.set(account.id, has)
            const next = nextLicenceChange(held, now)
            const nearest = nextChange.get(owner.id)
            if (next && (!nearest || next < nearest))
                nextChange.set(owner.id, next)
        }
        const covered = billingLive ? new Set(own.filter(a => cover.has(a.id)).map(a => a.id)) : null
        for (const id of entitledAccountIds({ ...owner, covered }, own))
            entitled.add(id)
        for (const [twin, main] of twinMainIds(own))
            mainOf.set(twin, main)
    }
    return { billingLive, accounts, entitled, mainOf, cover, nextChange }
}

/** The bot signed in to this game login: remembers it and, while billing is live, starts the time of a licence that waited for it. Repeating it changes nothing. */
export async function recordSignIn(tx: Tx, userId: string, login: GameLogin, now: Date) {
    const accountHash = gameLoginHash(login)
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update")
    await tx.insert(gameSignIns).values({ userId, accountHash, firstAt: now }).onConflictDoNothing()
    if (!await isBillingLive(tx))
        return undefined
    const [started] = await tx.update(licences)
        .set({ startsAt: now, endsAt: sql`${now.toISOString()}::timestamptz + make_interval(hours => ${licences.days} * 24)` })
        .where(and(eq(licences.usedBy, userId), eq(licences.accountHash, accountHash), isNotNull(licences.usedAt), isNull(licences.startsAt), isNull(licences.revokedAt)))
        .returning()
    if (started?.source === "trial")
        await insertNotification(tx, { userId, kind: "trial_started", data: { endsAt: started.endsAt!.toISOString() }, dedupKey: "trial_started" })
    return started
}
```

The interval is in hours because `days` would follow the session's time zone across a clock change. A test asserts exactly 28 × 24 hours.

Move `trialAccountHash` callers to `gameLoginHash` and delete the old name from `trial-guard.ts`. Add `releaseTrialAccount(tx, userId, hash)` there, which deletes the claim row for that user and hash.

- [ ] **Step 4: Run the new file and `trial.test.ts`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(db): one loader for which accounts have time`

---

### Task 4: The licence service

**Files:** create `apps/api/src/services/licences.ts`, `apps/api/test/licences.test.ts`; modify `apps/api/src/errors.ts` (add the six codes, no params) and `packages/i18n/catalogs/en/errors.json`.

- [ ] **Step 1: Write failing tests,** calling the service in `api.db.transaction`. Cover every rule in the spec's "Using a licence", "Which game account a licence covers" and "Refunds and corrections":
  - New login: waits. Signed-in login: starts now. Login with time: queues at the exact end.
  - A second licence on a waiting login: `LICENCE_WAITING`.
  - Someone else's licence: `NOT_FOUND`. A used one: `LICENCE_USED`. A cancelled one: `LICENCE_CANCELLED`.
  - Two players enter one code at once (`Promise.all`): one succeeds, the other gets `CODE_USED`.
  - A code entered, then released by removing the account: the entrant holds it, and the code still answers `CODE_USED`, also after the buyer is deleted.
  - Cancelling two queued licences together, with a third from another purchase behind them: the third moves to the end of the running one.
  - `cancelLicence` on the first of three queued: the later two move earlier with no gap.
  - `endLicence` on a running one: the queued one starts now. Called in the same instant it started: it is cancelled.
  - A trial on a login another player's trial claimed: `TRIAL_GAME_ACCOUNT_USED`. A released trial frees its claim.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.** Signatures and the core:

```ts
/** Lock order everywhere: the purchase, then the players in id order, then the licences. */
export async function lockUsers(tx: Tx, ids: string[])
export async function mintLicences(tx: Tx, input: { holderId: string; source: LicenceSource; days: number; count?: number; purchaseId?: string; grantedBy?: string; note?: string }): Promise<LicenceRow[]>  // codes only for "purchase"
export async function useLicence(db: Db, userId: string, input: { licenceId: string; accountId: string }, now?: Date): Promise<void>
export async function useCode(db: Db, userId: string, input: { code: string; accountId: string }, now?: Date): Promise<void>
/** For accounts.ts. `after` is null when the account was removed. Returns whether a licence came back to unused. */
export async function moveWaiting(tx: Tx, userId: string, before: GameLogin, after: GameLogin | null, now: Date): Promise<{ returned: boolean }>
export async function cancelLicence(db: Db, actorId: string, licenceId: string, now?: Date): Promise<void>
export async function endLicence(db: Db, actorId: string, licenceId: string, now?: Date): Promise<void>
export async function giveLicences(db: Db, actorId: string, input: { userId: string; count: number; days: number; note: string }): Promise<void>
/**
 * Go-live's part, called by billing.ts after it sets the switch. `mayRun` is the accounts that could run before it, oldest
 * first, and is empty for a verified player with none, who still gets an unused trial. Only verified players get trials.
 */
export async function grantGoLive(tx: Tx, players: { id: string; verified: boolean; mayRun: GameAccountRow[] }[], now: Date): Promise<{ trials: number; gifts: number }>
export async function listLicences(db: Reader, userId: string, now?: Date): Promise<Licence[]>

/** Puts an unused licence, already locked with its player, on a game login. */
async function attach(tx: Tx, licence: LicenceRow, userId: string, login: GameLogin, now: Date) {
    const accountHash = gameLoginHash(login)
    const held = await tx.select().from(licences)
        .where(and(eq(licences.usedBy, userId), eq(licences.accountHash, accountHash), isNull(licences.revokedAt)))
    if (held.some(l => licenceState(l, now) === "waiting"))
        throw fail("CONFLICT", LICENCE_WAITING)
    if (licence.source === "trial" && !await claimTrialAccounts(tx, userId, [login]))
        throw fail("FORBIDDEN", TRIAL_GAME_ACCOUNT_USED)
    const lastEnd = held.reduce<Date | null>((end, l) => l.endsAt && l.endsAt > (end ?? now) ? l.endsAt : end, null)
    const [signedIn] = await tx.select({ at: gameSignIns.firstAt }).from(gameSignIns)
        .where(and(eq(gameSignIns.userId, userId), eq(gameSignIns.accountHash, accountHash)))
    const startsAt = lastEnd ?? (signedIn ? now : null)
    const endsAt = startsAt && new Date(startsAt.getTime() + licence.days * DAY_MS)
    await tx.update(licences).set({ holderId: userId, usedBy: userId, usedAt: now, accountHash, startsAt, endsAt }).where(eq(licences.id, licence.id))
    if (licence.source === "trial" && startsAt)
        await trialStarted(tx, userId, endsAt!)
}

/** Takes a running or queued licence out and moves those behind it earlier, so no gap is left. */
async function closeGap(tx: Tx, gone: LicenceRow, now: Date) {
    const from = gone.startsAt! > now ? gone.startsAt! : now
    const cut = sql`make_interval(secs => ${(gone.endsAt!.getTime() - from.getTime()) / 1000})`
    await tx.update(licences).set({ startsAt: sql`${licences.startsAt} - ${cut}`, endsAt: sql`${licences.endsAt} - ${cut}` })
        .where(and(eq(licences.usedBy, gone.usedBy!), eq(licences.accountHash, gone.accountHash!), isNull(licences.revokedAt), gte(licences.startsAt, gone.endsAt!)))
}
```

Details that are easy to miss:
  - `useCode` checks in this order: unknown → `CODE_INVALID`; `codeUsedAt` or `usedAt` set → `CODE_USED`; `revokedAt` set → `CODE_REVOKED`. It sets `codeUsedAt`. The buyer entering their own code is allowed.
  - `attach` throws inside `useCode`'s transaction, so a refused account leaves the code unspent.
  - `moveWaiting`: if another account of the player still has the old login, do nothing. Otherwise clear `usedBy`, `usedAt` and `accountHash`, release a trial's claim, and if `after` is set call `attach` in a nested `tx.transaction`. On `LICENCE_WAITING` or `TRIAL_GAME_ACCOUNT_USED` keep it unused and return `returned: true`.
  - When several licences go at once, take them latest start first. `closeGap` works from the row it is given, and an earlier removal moves the later ones.
  - While billing is off, `attach` leaves a licence waiting even if the login has signed in before, and go-live starts it. On a login with time left it queues as usual, so the two never overlap. Correcting a name can reach `attach` then, after billing was turned back off.
  - `cancelLicence` allows unused, waiting and queued. `endLicence` allows running, and cancels when `startsAt` equals `now`.
  - Every admin change writes an audit row, and every change calls `alertsChanged` for the affected player.
  - `listLicences` returns those held, used or bought. `code` is shown only when the caller bought it, `codeUsedAt` is null and it is unused.

- [ ] **Step 4: Run the file.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): use, give away, cancel and end licences`

---

### Task 5: Switch over

The API, the runner and the contract change together, because each half alone would let paying players' bots stop. The commit is large; keep its steps in this order.

**Files:** `packages/contracts/src/{billing,index,schemas,data-export}.ts`; `apps/api/src/services/{accounts,billing,payments,purchases,points,data-export}.ts`; `apps/api/src/routers/{auth,client,admin}.ts`; `apps/api/src/auth/sessions.ts`; `apps/runner/src/{specs,proxies,store,supervisor}.ts`; delete `apps/runner/src/plan.ts`. Tests: `accounts`, `trial`, `purchases`, `paystack`, `points`, `plan-admin`, `admin-user-page`, `bot-cap`, `plans` in the API; `store`, `supervisor`, `proxies` in the runner.

- [ ] **Step 1: Change the contract** as the spec's API tables say. Exact shapes:

```ts
checkout: oc.input(z.object({ quantity: z.number().int().min(1).max(MAX_LICENCES_PER_PURCHASE) })).output(Checkout)
licences: oc.output(z.array(Licence))
useLicence: oc.input(z.object({ licenceId: z.uuid(), accountId: z.uuid() })).output(z.void())
redeemCode: oc.input(z.object({ code: z.string().trim().min(1).max(64), accountId: z.uuid() })).output(z.void())
redeemPoints: oc.input(z.object({ idempotencyKey: z.uuid() })).output(z.object({ balance: z.number().int(), licenceId: z.uuid() }))
// BillingConfig: { billingLive, onlinePayments, priceMinor, currency, days, points, pointsCost }
// Purchase: quantity replaces packageId, planId and seats. PaymentOutcome.delivered: { licences: number, points: number }
// PublicAccount gains licence: Cover.nullable()
// accounts.update answers PublicAccount.extend({ licenceReturned: z.boolean() }), so the field stays out of accounts.list
// accounts.remove answers z.object({ licenceReturned: z.boolean() }) in place of z.void()
// notifications.ts: purchase_completed gains optional `licences: number`; `packageId` and `codes` become optional,
//   so stored rows still parse. insertNotification parses what fulfil writes, so this can't wait for Task 6.
// PublicUser.accountLimit: users.max_bots while billing is off, MAX_ACCOUNTS while it is live, for sessions.ts and auth.ts
```

  Admin routes follow the spec's admin table.

- [ ] **Step 2: Rewrite the affected tests first** and run them to see them fail. New ones to add:
  - Ten licences bought in one payment run ten accounts of one login at once.
  - A webhook and `confirm` in parallel mint once.
  - Checkout of 10 at a price of 849 asks Paystack for 8490 and stores that amount; 0 and 51 are refused.
  - Refund with one licence each unused, waiting, queued and running: three are cancelled, the running one stays, all points go back. Repeat with two queued ones and a third behind them from another purchase: no gap is left.
  - Removing a waiting account returns the licence; with an event twin left, it stays.
  - Correcting a waiting account's name to a login that is new, has time, has signed in before, or already waits.
  - Renaming an account with running time: `ACCOUNT_LICENSED`. After its time ends: allowed.
  - Removing a running account and adding it back keeps `endsAt`.
  - With billing live, a 51st account is refused with `ACCOUNT_LIMIT`; with it off, `PLAN_LIMIT` answers as today.
  - Go-live, five players: one bot; three bots with `max_bots` 3; a login another trial claimed; a waiting licence; time already left. Add a main with its event twin, both when the login has signed in before and when it hasn't: they get one grant between them. Every account that could run before can run after. A player confirming their email at the same moment gets exactly one trial, and two go-lives at once grant once. Calling it again while live grants nothing. Back to free and live again gives 7 days to those without time.
  - Runner: `Action.Started` starts the waiting time once; a failed sign-in doesn't; a store write that throws once is retried at the next heartbeat; closing the run retries it too; a rename during sign-in credits the login the worker was started with; a deleted player's bot doesn't retry for ever.
  - Runner: of two accounts, the one whose time ends is stopped and the other keeps running.

- [ ] **Step 3: API.** In `accounts.ts`, `planStanding` and `lockPlan` read `loadStanding`. Starting an account without cover throws `NO_LICENCE`. `keepWithinPlan` counts against `MAX_ACCOUNTS` while live. `updateAccount` refuses a changed server or name while cover has started, and calls `moveWaiting` otherwise. Compare `gameLoginHash` values, so changing only capitals is allowed. `removeAccounts` runs in a transaction: lock the player, delete, then `moveWaiting(…, null)`. Delete `keepTrialAccountsOnce`.
  - Keep `stopUnentitled`, reading `loadStanding`, for `setRole` and `setMaxBots` in `admin.ts`. `bot-cap.test.ts` covers it with billing off and must pass unchanged. A demoted admin's accounts without time stop the same way while live. `setMaxBots` skips it while live: `max_bots` has no effect then, and a stopped account wouldn't start again when time is added. Refunds, cancels and ends don't call it.
  - Delete `services/{plans,codes,plan-admin}.ts` and their tests now, because they import what this task removes. `lockUser` callers use `lockUsers`. `plan-expiry.ts` and the banner part of `alerts.ts` stay until Task 6.
  - Reset the licence price, currency and points in `harness.ts`, or prices leak between test files.
  - `purchases.ts`: `fulfil` mints `seats` licences of `days` days, earns `points`, and writes `licences` in its notification, without `packageId` or `codes`. `markRefunded` locks the purchase, then the buyer together with every player who used its licences, in id order. The buyer matters: the points row it inserts needs their row too. Then it reads the licences again and cancels them, latest start first.
  - `payments.ts`: the amount is `quantity * licencePriceMinor`; `points` on the purchase is `quantity * licencePoints`. A null price answers `PACKAGE_NOT_SOLD`; rename that code to `LICENCES_NOT_SOLD` in the errors list and catalogs.
  - `points.ts`: redemption mints one `points` licence and stores `licenceId` on the ledger row. A repeated key finds it there.
  - `auth.ts`: confirming an email mints the trial licence when billing is live, unless the player has had one. Keep `billingLiveForTrial`.
  - `billing.ts`, `goLive`, in this order in one transaction:
    1. `select … from app_settings for update`. Return if already live.
    2. Lock the active players in id order, then `loadStanding`, to learn which accounts may run. In the other order, an account started in between would be missed and its bot would stop.
    3. Set the switch.
    4. Start waiting licences whose login is in `game_sign_ins`, and send `trial_started` for a trial. A bot that signed in while billing was off is already running and won't sign in again.
    5. `loadStanding` again, now with licences, to skip accounts that have time or wait. Then `grantGoLive`, which grants once per `gameLoginHash` for each player, because a main and its event twin share one.
  - `verifyEmail` calls `billingLiveForTrial` before it updates `users`. Then everything locks the settings row first and players second, so it can't deadlock with go-live, and the player gets a trial from exactly one side.

- [ ] **Step 4: Runner.** `specs.ts` and `proxies.ts` call `loadStanding`; wake-ups use its `nextChange`. In `store.ts`, `runLoggedIn(id, ownerId, login)` calls `recordSignIn` and then sets `logged_in_at`, in one transaction. That order matches deleting a player, which locks `users` first. In `supervisor.ts`, `start()` copies `{ ownerId, serverId, name }` from the spec it starts the worker with and keeps it with that worker and run. Don't read `bot.spec` later: a rename replaces it before the old worker has gone. Keep the sign-in pending until the write succeeds, trying again at each heartbeat and when the run closes. Treat `isMissingParent` as done, since the player was deleted.

- [ ] **Step 5: Run** the API and runner suites, one after the other, then `pnpm typecheck`. Type errors are expected only in the client and admin apps, and in `alerts.ts` and `plan-expiry.ts`. The points banner cases in `alerts.test.ts` and `plan-expiry.test.ts` may fail too. Tasks 6 to 8 fix all of these; anything else that fails is a bug. Don't push the branch before then.
- [ ] **Step 6: Commit** `feat: game accounts run on licences once billing is live`

---

### Task 6: Reminders and banners

**Files:** create `apps/api/src/services/licence-expiry.ts` and `test/licence-expiry.test.ts`; modify `packages/contracts/src/{notifications,alerts}.ts`, `apps/api/src/services/alerts.ts`, `apps/api/src/server.ts`, `packages/i18n/catalogs/en/notifications.json`; tests `alerts`, `notifications`, `mailer`.

- [ ] **Step 1: Failing tests,** using `api.planTick(now)` (rename it `licenceTick`):
  - Ten accounts ending 40 minutes apart at most send one 7-day reminder naming all ten, and none on the next tick.
  - One queued licence: no reminder. A 7-day trial: no 7-day reminder, one 1-day reminder.
  - "Has ended" names only accounts that have ended, waits for the whole unbroken time, and is not sent for time that ended over 7 days ago.
  - A removed account gets no message.
  - Billing off: nothing is sent.
  - A stored `plan_expiring` or `purchase_completed` row in the old shape still renders.
  - Banners while live: time ending within 3 days with nothing queued, no account with time, and points. While billing is off these are null, and the over-limit banner shows as today, so `alerts.test.ts` keeps that case unchanged.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Keep `plan-expiry.ts`'s advisory lock per player and its poll interval. Work per player: group their licences by login, build unbroken runs, choose due accounts, send one message, and set the marker column on the last licence of each run. `plan_expiring` and `plan_expired` gain an optional `accounts: { name, endsAt }[]`. `purchase_completed` changed in Task 5; its text now names the number of licences. Dedup keys use the ids of the licences told, sorted and hashed.
- [ ] **Step 4: Run and commit** `feat(api): one reminder for all the accounts whose time is ending`

---

### Task 7: Player app

**Files:** `apps/client/src/pages/{Plan,PlanReturn}.tsx`, `components/plan/*`, `components/AccountCard.tsx`, `account-state.ts`, `alert-banners.ts`, `plan-model.ts`, `use-billing.ts`, `packages/i18n/catalogs/en/client.json`. Tests: `plan-model`, `account-card`, `account-center`, `alert-banners`.

- [ ] **Step 1: Failing model tests** in `plan-model.test.ts`: the total for a quantity; "3 licences: three accounts for 28 days, or one account for 84 days"; grouping into unused, on an account, and finished; which accounts the return page offers (no time and not waiting).
- [ ] **Step 2: Build the components**
  - `BuyCard`: an antd `InputNumber` from 1 to 50, the total through `formatMoney`, the example line, one Pay button. With no price it shows the existing "not sold online" note.
  - `LicencesCard` replaces `CurrentPlanCard` and the codes tab. Use opens `UseLicenceDialog`: an account picker, then "This can't be moved later. If the game bans this account, the licence isn't refunded."
  - `RedeemCodeCard` gains the account picker and shares the dialog's confirm step. A pending `/redeem?code=` link still waits for sign-in, and for the player to pick an account.
  - `PlanReturn` offers the new licences on accounts without time.
  - `usePlanHint` in `account-state.ts` uses the account's `licence` while billing is live, and `accountLimit` while it is off.
  - `AccountCard`: "Runs until …", "Starts at first sign-in", or "No licence" with Use licence or Buy. Starting an account without time opens the same choice, with the trial first when it is unused. After a name correction that returned a licence, say so.
- [ ] **Step 3: Text.** Add English keys under `licences.*` and remove unused `plan.*` keys. Write as the rest of the app does: "licence", "28 days", never "month" or "plan".
- [ ] **Step 4:** `pnpm --filter @gge/client test`, typecheck, lint. Expected: PASS.
- [ ] **Step 5: Commit** `feat(client): buy, use and give away licences`

---

### Task 8: Admin app

**Files:** `apps/admin/src/pages/{Billing,Users,UserDetail}.tsx`, `components/{UserPlanPanel,UserControls}.tsx` (rename the panel to `UserLicencesPanel.tsx`), `packages/i18n/catalogs/en/admin.json`.

- [ ] **Step 1:** Billing page: price, currency, points per licence, points cost and trial days in one form. Remove packages and plans. Recording a sale takes a quantity.
- [ ] **Step 2:** User page: a table of the player's licences with state, source, account, start and end; actions Give, Cancel and End now, each asking for confirmation. Remove the limit override.
- [ ] **Step 3:** The user filter reads licences: on a trial, ending within 7 days, none. Update its API query and `admin-paging.test.ts`.
- [ ] **Step 4:** Typecheck and lint. Expected: PASS across the whole repo now.
- [ ] **Step 5: Commit** `feat(admin): manage licences in place of plans`

---

### Task 9: Remove the old code, and update docs, languages and dashboards

- [ ] **Step 1:** Delete `apps/api/src/services/plan-expiry.ts` and `packages/contracts/src/plans.ts`. First move `PLAN_LIMIT` to `entitlement.ts` and `TRIAL_GAME_ACCOUNT_USED` to `licences.ts`; both stay in use. Move `isBillingLive` into `packages/db/src/licences.ts` and delete `packages/db/src/plans.ts`. Delete tests that only cover removed behaviour.
- [ ] **Step 2:** Remove from `schema.ts`: `plans`, `packages`, `planPeriods`, `licenseCodes`, `purchases.packageId`, `pointsLedger.periodId`, `users.maxBotsOverride`, `appSettings.pointsRedeemPlan` and `pointsRedeemDays`. Run `pnpm --filter @gge/db generate --name licences_forget_old`, then replace the SQL file's content with the comment `-- The tables and columns leave the database in the next release: the old containers still use them while this one deploys.` Keep the snapshot. Update the harness's settings reset.
- [ ] **Step 3:** `grep -rnE "maxBotsOverride|planPeriods|licenseCodes|packageId|PLAN_IDS|myPlan|NO_PLAN" apps packages --include=*.ts --include=*.tsx --exclude-dir=node_modules`. Expected: only the tolerant old-notification shape.
- [ ] **Step 4:** Rewrite `apps/docs/src/content/docs/plans.mdoc` for licences, keeping its address, `{% plan_gate %}` and the anchors other pages link to. Update the error pages, `docs/deployment/env.md` and `infra/grafana/dashboards/players.json`, whose SQL repeats the old rule. The dashboard's role can't read `account_hash`, so show each player's running, waiting and unused licences, not which account each is on. Run the docs build, because CI isn't running, and `apps/runner/test/dashboards.test.ts`.
- [ ] **Step 5:** Translate the changed keys in the other 27 catalogs, following `packages/i18n/GLOSSARY.md`, one language group at a time. `pnpm i18n:check` and `pnpm i18n:literals` pass.
- [ ] **Step 6:** `pnpm check`, split by package if it runs long. Expected: PASS.
- [ ] **Step 7: Commit** `refactor: remove plans and packages`

---

### Task 10: Prove it in the real app, then open the pull request

- [ ] **Step 1:** With @verify, run `pnpm dev` with a Paystack **test** key and set a price in the admin app. As a player at desktop and phone width: buy three, see the total, use one, give one to a second user, enter the code there. Keep screenshots.
- [ ] **Step 2:** Turn billing on with two seeded accounts that may both run. Both still can, each with 7 days.
- [ ] **Step 3:** Set one account's `ends_at` to a minute ahead. It stops and the other keeps running. Add a licence and it starts again.
- [ ] **Step 4:** Turn billing off. The app shows no licences anywhere, and one bot runs.
- [ ] **Step 5:** Open a draft pull request into `refactor/monorepo` with the production counts, the screenshots and these notes: merging deploys and restarts every bot, and players see no change until billing is live. The owner merges.

### Task 11: The second release

Only after the first is live and healthy for a day.

- [ ] **Step 1:** `pnpm --filter @gge/db exec drizzle-kit generate --custom --name drop_plans`, with:

```sql
DROP TRIGGER users_plan_notify_desired ON users;
--> statement-breakpoint
CREATE TRIGGER users_plan_notify_desired AFTER UPDATE OF status, max_bots, role ON users
    FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
--> statement-breakpoint
ALTER TABLE points_ledger DROP COLUMN period_id;
--> statement-breakpoint
DROP TABLE plan_periods;
--> statement-breakpoint
DROP TABLE license_codes;
--> statement-breakpoint
ALTER TABLE purchases DROP COLUMN package_id;
--> statement-breakpoint
DROP TABLE packages;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN max_bots_override;
--> statement-breakpoint
ALTER TABLE app_settings DROP COLUMN points_redeem_plan, DROP COLUMN points_redeem_days;
--> statement-breakpoint
DROP TABLE plans;
```

- [ ] **Step 2:** The migration test from Task 2 can no longer run, because its old tables are gone. Delete it in the same commit.
- [ ] **Step 3:** Run the API and runner suites. Take a database backup before merging. Open the pull request; the owner merges.

## Before billing goes live

These are for the owner, and don't hold up the work above: measure memory and CPU per bot in production, check there are enough proxy places, finish auto-renewal (project 2), and have the lawyer read the terms.
