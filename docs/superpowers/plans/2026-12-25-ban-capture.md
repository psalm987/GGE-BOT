# Ban Capture Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the game says an account is banned, save what the bot was doing before it: settings, runs, refusals, proxy and log.

**Architecture:** The game reports a ban only in its answer to a login, so the run that caused it is an earlier one. A new column records which runs got past login, which gives the time the bot last played. When a worker reports a ban, the supervisor first marks the account banned as it does today, then separately asks the store to save a report. A failure to save it never affects the ban handling.

**Tech Stack:** Node 22.18+, TypeScript, Drizzle ORM on Postgres, Zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-admin-b-account-page-ban-review-design.md`, section 2.

**Depends on:** `2026-12-25-problem-history.md`, for `problem_hours`.

**In scope:** saving reports, deleting old ones, and the player's data export. **Not in scope:** the Bans page, the account page and the admin's note field in the UI. The `note` column is created here so the page needs no migration for it.

---

## Before you start

- Branch `feat/ban-capture` from `feat/problem-history`, or from `refactor/monorepo` once that is merged. The PR target is `refactor/monorepo`. Never target `main`.
- Run one test command at a time. Before each commit that changes code, run the project's `verify` skill.
- Never cause a ban on a live account to test this. The fake bot in `apps/runner/test/fixtures/fake-bot.mjs` reports one for any account named `banned-...`.
- One runner test already fails without these changes: `supervisor.test.ts`, "a worker's shop list is kept under its account's server" (4 of 4 runs on `8af5a056`, 2026-12-25). Where a step expects the runner's tests to pass, that one is the exception until it is fixed separately.
- End every commit message with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Files

| File | Change |
|---|---|
| `packages/contracts/src/ban-reports.ts` | New. The snapshot's shape. |
| `packages/contracts/src/index.ts`, `src/data-export.ts` | Export it; add `banReports` to the data export. |
| `packages/db/src/schema.ts`, `packages/db/drizzle/` | `bot_runs.logged_in_at` and table `ban_reports`. |
| `apps/runner/src/store.ts` | `runLoggedIn` and `recordBan`. |
| `apps/runner/src/supervisor.ts`, `src/main.ts` | Call them, and pass the runner's version. |
| `apps/runner/src/maintenance.ts` | Deletes reports after 365 days. |
| `apps/api/src/services/data-export.ts` | Reads the player's reports. |
| `docs/deployment/operations.md` | Retention table. |

---

### Task 1: The columns, the table and the snapshot's shape

**Files:**
- Create: `packages/contracts/src/ban-reports.ts`
- Modify: `packages/contracts/src/index.ts`, `packages/db/src/schema.ts`

- [ ] **Step 1: Write the contract**

```ts
// packages/contracts/src/ban-reports.ts
import * as z from "zod"

const At = z.iso.datetime()

/**
 * What the bot was doing before a ban, as the runner saved it when a login was refused. Times are ISO strings, as the
 * column is jsonb. Raise `version` when a field changes meaning.
 */
export const BanSnapshot = z.object({
    version: z.literal(1),
    /** The game's reason. */
    reason: z.string(),
    runnerVersion: z.string(),
    /** The humanize flags the account's bot ran with. */
    humanize: z.record(z.string(), z.boolean()),
    /** Each plugin that was on, with its options. */
    plugins: z.record(z.string(), z.record(z.string(), z.unknown())),
    /** Never the proxy's URL, which holds its password. */
    proxy: z.object({ id: z.uuid(), label: z.string(), hostHint: z.string() }).nullable(),
    /** The runs open at any time from 24 hours before the bot last played, oldest first. The one that found the ban has no end. */
    runs: z.array(z.object({ id: z.number().int(), startedAt: At, loggedInAt: At.nullable(), endedAt: At.nullable(), endReason: z.string().nullable(), error: z.string().nullable() })),
    /** The game's refusals by hour over the same time. */
    problems: z.array(z.object({ hour: At, plugin: z.string(), command: z.string(), error: z.string(), count: z.number().int() })),
    /** Every log line still kept for the account, oldest first. `parts` is the worker's raw line. */
    logs: z.array(z.object({ ts: At, level: z.number().int(), message: z.string(), parts: z.unknown(), plugin: z.string().nullable() })),
})
export type BanSnapshot = z.infer<typeof BanSnapshot>
```

In `packages/contracts/src/index.ts`, after `export * from "./auto-station.ts"`:

```ts
export * from "./ban-reports.ts"
```

- [ ] **Step 2: Change the schema**

In `packages/db/src/schema.ts`, add `type BanSnapshot` to the `@gge/contracts` import. In `botRuns`, after `startedAt`:

```ts
    /** When the game let the bot in. Null for a run that never got past login, and for runs from before this was kept. */
    loggedInAt: timestamp("logged_in_at", { withTimezone: true }),
```

After `botRuns`:

```ts
/**
 * What the bot was doing before each ban. Bot logs and refusals are gone within days, so they are copied here. The
 * runner writes one when a login is refused with a ban; the admin's note is the only part that changes.
 */
export const banReports = pgTable("ban_reports", {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").notNull().references(() => gameAccounts.id, { onDelete: "cascade" }),
    /** The run that found the ban. No foreign key: runs are deleted sooner than reports. */
    runId: bigint("run_id", { mode: "number" }).unique(),
    /** When the login was refused, which can be hours after the ban. */
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
    bannedUntil: timestamp("banned_until", { withTimezone: true }),
    /** When the last run that got past login ended; null when none is known. */
    lastPlayedAt: timestamp("last_played_at", { withTimezone: true }),
    snapshot: jsonb("snapshot").$type<BanSnapshot>().notNull(),
    note: text("note"),
}, t => [index("ban_reports_account").on(t.accountId, t.detectedAt), index("ban_reports_detected").on(t.detectedAt)])
```

- [ ] **Step 3: Generate the migration**

Run: `pnpm --filter @gge/db generate --name ban_reports`
Expected: a new SQL file that adds `bot_runs.logged_in_at` and creates `ban_reports` with its foreign key, unique constraint and two indexes, and nothing else.

- [ ] **Step 4: Typecheck, then commit**

Run: `pnpm typecheck`
Expected: PASS.

```bash
git add packages/contracts/src packages/db/src/schema.ts packages/db/drizzle
git commit -m "feat(db): a table for what a bot did before a ban"
```

---

### Task 2: Record when a run gets past login

**Files:**
- Modify: `apps/runner/src/store.ts` (after `openRun`)
- Modify: `apps/runner/src/supervisor.ts` (`SupervisorDeps.store`, and `case Action.Started`)
- Test: `apps/runner/test/supervisor.test.ts`

- [ ] **Step 1: Write the failing test**

The fake bot's `silent` mode reports that it logged in; its `login` mode never does.

```ts
describe("a run's login", () => {
    test("is stamped once the game lets the bot in, and stays empty for a run that never got that far", async () => {
        const playing = await addAccount("silent-login-stamp")
        const waiting = await addAccount("login-no-stamp")
        await reconcile()
        await until(async () => (await runs(playing))[0]?.loggedInAt)
        await until(async () => (await runs(waiting)).length)

        const [run] = await runs(playing)
        expect(run!.loggedInAt!.getTime()).toBeGreaterThanOrEqual(run!.startedAt.getTime())
        expect((await runs(waiting))[0]!.loggedInAt).toBeNull()
    })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @gge/runner exec vitest run test/supervisor.test.ts -t "login"`
Expected: the new test FAILS with "condition not met in time".

- [ ] **Step 3: Implement**

In `store.ts`, after `openRun`:

```ts
        /** The game let this run's bot in. Called again after a reconnect within the run, which changes nothing. */
        async runLoggedIn(id: number | undefined) {
            if (id !== undefined)
                await db.update(botRuns).set({ loggedInAt: sql`now()` }).where(and(eq(botRuns.id, id), isNull(botRuns.loggedInAt)))
        },
```

In `SupervisorDeps.store`, after `openRun`:

```ts
        runLoggedIn(id: number | undefined): Promise<void>
```

In `case Action.Started`, after the `setStatus` line:

```ts
                this.track((async () => store.runLoggedIn(await bot.runId))())
```

- [ ] **Step 4: Run the supervisor tests, then commit**

Run: `pnpm --filter @gge/runner exec vitest run test/supervisor.test.ts`
Expected: PASS.

```bash
git add apps/runner/src/store.ts apps/runner/src/supervisor.ts apps/runner/test/supervisor.test.ts
git commit -m "feat(runner): keep when each run got past login"
```

---

### Task 3: Save a report

**Files:**
- Modify: `apps/runner/src/store.ts`
- Test: `apps/runner/test/ban-reports.test.ts` (new)

- [ ] **Step 1: Write the failing tests**

```ts
// apps/runner/test/ban-reports.test.ts
import { randomUUID } from "node:crypto"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from "vitest"
import { BanSnapshot } from "@gge/contracts"
import { banReports, botLogs, botRuns, createDb, gameAccounts, proxies, servers, users, type Db } from "@gge/db"
import { createStore, type BanFacts, type Store } from "../src/store.ts"

const HOUR = 60 * 60_000
let db: Db
let store: Store
let ownerId: string
let accountId: string
let now: number

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
})
afterAll(() => db.$pool.end())
beforeEach(async () => {
    const name = `ban-${randomUUID()}`
    const [owner] = await db.insert(users).values({ username: name, passwordHash: "x" }).returning()
    ownerId = owner!.id
    const [account] = await db.insert(gameAccounts).values({ ownerId, name, serverId: 26, passwordSealed: Buffer.from("x") }).returning()
    accountId = account!.id
    now = Date.now()
    // Long enough that nothing is written until recordBan flushes.
    store = createStore(db, { flushMs: 60_000 })
})
afterEach(() => db.delete(users).where(eq(users.id, ownerId)))

const hoursAgo = (hours: number) => new Date(now - hours * HOUR)
type RunTimes = { started: number; ended?: number; loggedIn?: boolean; endReason?: string }
async function addRun({ started, ended, loggedIn = true, endReason = "error" }: RunTimes) {
    const [run] = await db.insert(botRuns).values({
        accountId, startedAt: hoursAgo(started), loggedInAt: loggedIn ? hoursAgo(started) : null,
        ...(ended !== undefined && { endedAt: hoursAgo(ended), endReason }),
    }).returning()
    return run!.id
}
const facts = (more: Partial<BanFacts> = {}): BanFacts => ({
    runId: undefined, reason: "IS_BANNED", bannedUntil: new Date("2030-01-01T00:00:00Z"), detectedAt: new Date(now),
    plugins: { attackKhan: { state: true, filename: "plugins/attack/attackKhan", eventOnly: 72, horse: "2" } },
    proxyId: undefined, humanize: { login_sequence: true }, runnerVersion: "1.2.3", ...more,
})
const reports = () => db.select().from(banReports).where(eq(banReports.accountId, accountId))

test("a ban found hours after the bot last played keeps the time around that play", async () => {
    await addRun({ started: 60, ended: 40 })
    const long = await addRun({ started: 35, ended: 5 })
    const found = await addRun({ started: 0, loggedIn: false })
    const refuse = (hours: number, error: string) => store.noteRefusal(accountId, { plugin: "attackKhan", command: "cra", error, at: now - hours * HOUR })
    refuse(6, "LORD_IS_USED")
    refuse(50, "COOLING_DOWN")
    store.log(accountId, 2, ["[", "bot", "] ", "IS_BANNED"], "IS_BANNED")

    await store.recordBan(accountId, facts({ runId: found }))

    const [report] = await reports()
    expect(report).toMatchObject({ runId: found, detectedAt: new Date(now), lastPlayedAt: hoursAgo(5), bannedUntil: new Date("2030-01-01T00:00:00Z"), note: null })
    const snapshot = BanSnapshot.parse(report!.snapshot)
    expect(snapshot).toMatchObject({ version: 1, reason: "IS_BANNED", runnerVersion: "1.2.3", humanize: { login_sequence: true }, proxy: null })
    expect(snapshot.plugins, "the runner's own fields are left out").toEqual({ attackKhan: { horse: "2" } })
    expect(snapshot.runs.map(run => [run.id, run.endedAt])).toEqual([[long, hoursAgo(5).toISOString()], [found, null]])
    expect(snapshot.problems.map(problem => problem.error)).toEqual(["LORD_IS_USED"])
    expect(snapshot.logs, "a line still waiting to be written is included").toMatchObject([{ message: "IS_BANNED", parts: ["[", "bot", "] ", "IS_BANNED"] }])
})

test("a ban with no known last play still saves the day before it was found", async () => {
    const unknown = await addRun({ started: 3, ended: 2, loggedIn: false })
    const found = await addRun({ started: 0, loggedIn: false })
    store.noteRefusal(accountId, { plugin: "attackKhan", command: "cra", error: "LORD_IS_USED", at: now - 2 * HOUR })

    await store.recordBan(accountId, facts({ runId: found }))

    const [report] = await reports()
    expect(report!.lastPlayedAt).toBeNull()
    expect(report!.snapshot.runs.map(run => run.id)).toEqual([unknown, found])
    expect(report!.snapshot.problems).toHaveLength(1)
})

test("a run the runner lost ended with its last log line, not when the runner came back", async () => {
    await addRun({ started: 10, ended: 2, endReason: "runner_lost" })
    await db.insert(botLogs).values([{ accountId, level: 0, message: "last sign of life", ts: hoursAgo(7) }, { accountId, level: 0, message: "a later run", ts: hoursAgo(1) }])

    await store.recordBan(accountId, facts())

    expect((await reports())[0]!.lastPlayedAt).toEqual(hoursAgo(7))
})

test("the proxy is named without its URL", async () => {
    const [proxy] = await db.insert(proxies).values({ label: `p-${randomUUID()}`, urlSealed: Buffer.from("sealed"), hostHint: "http://proxy.test:8080" }).returning()
    try {
        await store.recordBan(accountId, facts({ proxyId: proxy!.id }))
        expect((await reports())[0]!.snapshot.proxy).toEqual({ id: proxy!.id, label: proxy!.label, hostHint: "http://proxy.test:8080" })
    } finally {
        await db.delete(proxies).where(eq(proxies.id, proxy!.id))
    }
})

test("the same run's ban is saved once, and a deleted account's not at all", async () => {
    const found = await addRun({ started: 0, loggedIn: false })
    await store.closeRun(found, "banned", "IS_BANNED")
    await store.recordBan(accountId, facts({ runId: found }))
    await store.recordBan(accountId, facts({ runId: found }))
    expect(await reports()).toHaveLength(1)
    expect((await reports())[0]!.snapshot.runs, "saved as open even when it was closed first").toMatchObject([{ id: found, endedAt: null, endReason: null }])

    await expect(store.recordBan(randomUUID(), facts())).resolves.toBeUndefined()
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @gge/runner exec vitest run test/ban-reports.test.ts`
Expected: FAIL, `store.recordBan is not a function`.

- [ ] **Step 3: Implement**

In `apps/runner/src/store.ts`:

Extend the imports: `desc`, `isNotNull`, `ne` and `or` from `drizzle-orm`; `LOG_RETENTION` and `type BanSnapshot` from `@gge/contracts`; `banReports` from `@gge/db`. (`problemHours` and `hourOf` came with the problem history.)

After the `LoginHold` type:

```ts
/** What the supervisor knows about a ban. The store adds the runs, refusals and log it holds. */
export type BanFacts = {
    /** The run whose login was refused. */
    runId: number | undefined
    reason: string
    bannedUntil: Date | null
    detectedAt: Date
    /** As the worker was given them. */
    plugins: Record<string, Record<string, unknown>>
    proxyId: string | undefined
    humanize: Record<string, boolean>
    runnerVersion: string
}

/** What the runner adds to a plugin's options for the worker, which no player set. */
const WORKER_FIELDS = new Set(["state", "filename", "eventOnly"])
const optionsOnly = (plugins: BanFacts["plugins"]) => Object.fromEntries(Object.entries(plugins)
    .map(([key, config]) => [key, Object.fromEntries(Object.entries(config).filter(([field]) => !WORKER_FIELDS.has(field)))]))
const iso = (at: Date | null) => at?.toISOString() ?? null
```

Inside `createStore`, before its `return`:

```ts
    /**
     * When the bot last played: the end of its latest run that got past login, leaving out the one that found the ban.
     * A run the runner lost was closed only when the runner came back, so its last log line stands for its end.
     */
    async function lastPlayed(accountId: string, foundBy: number | undefined) {
        const [run] = await db.select().from(botRuns)
            .where(and(eq(botRuns.accountId, accountId), isNotNull(botRuns.loggedInAt), foundBy === undefined ? undefined : ne(botRuns.id, foundBy)))
            .orderBy(desc(botRuns.id)).limit(1)
        if (!run?.endedAt || run.endReason !== "runner_lost")
            return run?.endedAt ?? null
        const [line] = await db.select({ ts: botLogs.ts }).from(botLogs)
            .where(and(eq(botLogs.accountId, accountId), gte(botLogs.ts, run.startedAt), lt(botLogs.ts, run.endedAt)))
            .orderBy(desc(botLogs.ts)).limit(1)
        return line?.ts ?? run.endedAt
    }
```

In the returned object, after `endAccount`:

```ts
        /**
         * Saves what the bot was doing before a ban, once per run. Kept apart from endAccount, so a report that can't be
         * saved never leaves the account looking anything but banned. A deleted account is left alone.
         */
        async recordBan(accountId: string, { runId, reason, bannedUntil, detectedAt, plugins, proxyId, humanize, runnerVersion }: BanFacts) {
            // The lines and refusals that led here may still be waiting to be written.
            await flush()
            const lastPlayedAt = await lastPlayed(accountId, runId)
            const since = new Date((lastPlayedAt ?? detectedAt).getTime() - HISTORY_MS)
            const [runs, problems, lines, [proxy]] = await Promise.all([
                db.select().from(botRuns)
                    .where(and(eq(botRuns.accountId, accountId), or(isNull(botRuns.endedAt), gte(botRuns.endedAt, since)))).orderBy(asc(botRuns.id)),
                db.select().from(problemHours)
                    .where(and(eq(problemHours.accountId, accountId), gte(problemHours.hour, hourOf(since)))).orderBy(asc(problemHours.hour), asc(problemHours.id)),
                db.select().from(botLogs).where(eq(botLogs.accountId, accountId)).orderBy(desc(botLogs.id)).limit(LOG_RETENTION.perAccount),
                proxyId ? db.select({ id: proxies.id, label: proxies.label, hostHint: proxies.hostHint }).from(proxies).where(eq(proxies.id, proxyId)) : [],
            ])
            const snapshot: BanSnapshot = {
                version: 1, reason, runnerVersion, humanize, plugins: optionsOnly(plugins), proxy: proxy ?? null,
                // The run that found the ban may be closed by now or not; it is always saved as open.
                runs: runs.map(({ id, startedAt, loggedInAt, endedAt, endReason, error }) => ({
                    id, startedAt: startedAt.toISOString(), loggedInAt: iso(loggedInAt),
                    ...(id === runId ? { endedAt: null, endReason: null, error: null } : { endedAt: iso(endedAt), endReason, error }),
                })),
                problems: problems.map(({ hour, plugin, command, error, count }) => ({ hour: hour.toISOString(), plugin, command, error, count })),
                logs: lines.reverse().map(({ ts, level, message, parts, plugin }) => ({ ts: ts.toISOString(), level, message, parts, plugin })),
            }
            await db.insert(banReports).values({ accountId, runId: runId ?? null, detectedAt, bannedUntil, lastPlayedAt, snapshot })
                .onConflictDoNothing({ target: banReports.runId })
                .catch(error => {
                    if (!isMissingParent(error)) throw error
                })
        },
```

- [ ] **Step 4: Run the tests, then commit**

Run: `pnpm --filter @gge/runner exec vitest run test/ban-reports.test.ts test/store.test.ts`
Expected: PASS.

```bash
git add apps/runner/src/store.ts apps/runner/test/ban-reports.test.ts
git commit -m "feat(runner): save what a bot did before a ban"
```

---

### Task 4: Save one whenever a bot finds a ban

**Files:**
- Modify: `apps/runner/src/supervisor.ts` (imports, `SupervisorDeps`, `case Action.BotState`)
- Modify: `apps/runner/src/main.ts` (the `Supervisor` options)
- Test: `apps/runner/test/supervisor.test.ts`

- [ ] **Step 1: Write the failing tests**

Add `banReports` to the `@gge/db` import, and put these after "a worker that reports its ban twice notifies the owner once":

```ts
    test("a ban saves what the bot was running", async () => {
        supervisor = makeSupervisor({ runnerVersion: "9.9.9", humanizeFor: () => ({ login_sequence: true }) })
        const id = await addAccount("banned-report")
        await db.insert(pluginSettings).values({ accountId: id, pluginKey: "feast", enabled: true, options: { useCoins: true } })
        await reconcile()
        const report = await until(async () => (await db.select().from(banReports).where(eq(banReports.accountId, id)))[0])

        expect(report).toMatchObject({ runId: (await runs(id))[0]!.id, bannedUntil: new Date("2030-01-01T00:00:00Z"), lastPlayedAt: null })
        expect(report!.snapshot).toMatchObject({ reason: "IS_BANNED", runnerVersion: "9.9.9", humanize: { login_sequence: true }, plugins: { feast: { useCoins: true } } })
    })

    test("a report that can't be saved is logged, and the account is still banned and its owner told", async () => {
        const errors: unknown[][] = []
        supervisor = makeSupervisor({
            logger: { warn() {}, error: (...args) => void errors.push(args) },
            store: { ...store, recordBan: async () => { throw new Error("disk full") } },
        })
        const id = await addAccount("banned-unsaved")
        await reconcile()
        await until(async () => (await notified(id)).length)
        await until(async () => (await runs(id))[0]?.endReason === "banned")

        expect((await status(id))?.actualState).toBe("banned")
        expect(await desired(id)).toBe("stopped")
        expect(errors.flat().map(String)).toContain("Error: disk full")
    })
```

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @gge/runner exec vitest run test/supervisor.test.ts -t "ban"`
Expected: both new tests FAIL. The other ban tests pass.

- [ ] **Step 3: Implement**

In `supervisor.ts`, add `BanFacts` to the type import from `./store.ts`. In `SupervisorDeps.store`, after `endAccount`:

```ts
        /** Saves what the bot was doing before a ban, for the admin app. */
        recordBan(accountId: string, ban: BanFacts): Promise<void>
```

In `SupervisorDeps`, after `humanizeFor`:

```ts
    /** This runner's version, which a ban report names. */
    runnerVersion?: string
```

In `case Action.BotState`, in the banned or auth_failed branch, between `this.end(...)` and `this.forget(...)`:

```ts
                    if (state.state === "banned")
                        this.recordBan(bot, state.reason, bannedUntil)
```

After the `end` method:

```ts
    /** Tracked on its own, so a report that fails is logged and changes nothing about the ban. */
    private recordBan(bot: Bot, reason: string, bannedUntil: Date | null) {
        const { runId, proxyId, spec: { accountId, plugins } } = bot
        const detectedAt = new Date(this.now())
        this.track((async () => this.deps.store.recordBan(accountId, {
            runId: await runId, reason, bannedUntil, detectedAt, plugins, proxyId,
            humanize: this.deps.humanizeFor?.(accountId) ?? {}, runnerVersion: this.deps.runnerVersion ?? "unknown",
        }))())
    }
```

In `main.ts`, in the `Supervisor` options after `humanizeFor`:

```ts
    runnerVersion: VERSION,
```

- [ ] **Step 4: Run the runner's tests and typecheck, then commit**

Run: `pnpm --filter @gge/runner test`, then `pnpm --filter @gge/runner typecheck`
Expected: both pass.

```bash
git add apps/runner/src/supervisor.ts apps/runner/src/main.ts apps/runner/test/supervisor.test.ts
git commit -m "feat(runner): keep a report of every ban"
```

---

### Task 5: Delete reports after a year

**Files:**
- Modify: `apps/runner/src/maintenance.ts`, `docs/deployment/operations.md`
- Test: `apps/runner/test/maintenance.test.ts`

- [ ] **Step 1: Write the failing test**

Add `banReports` to the `@gge/db` import and `type BanSnapshot` from `@gge/contracts`, then:

```ts
test("ban reports are kept for a year", async () => {
    const snapshot: BanSnapshot = { version: 1, reason: "IS_BANNED", runnerVersion: "1", humanize: {}, plugins: {}, proxy: null, runs: [], problems: [], logs: [] }
    const add = (note: string, days: number) => ({ accountId, note, snapshot, detectedAt: ago("days", days) })
    await db.insert(banReports).values([add("364d", 364), add("366d", 366)])
    await run()
    expect((await db.select().from(banReports).where(eq(banReports.accountId, accountId))).map(report => report.note)).toEqual(["364d"])
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @gge/runner exec vitest run test/maintenance.test.ts`
Expected: FAIL, both reports are still there.

- [ ] **Step 3: Implement**

Add `banReports` to the import, then:

```ts
export const BAN_REPORT_RETENTION_DAYS = 365
```

```ts
    { name: "ban_reports", run: () => purge(db, banReports, lt(banReports.detectedAt, ago("days", BAN_REPORT_RETENTION_DAYS)), batch) },
```

In the retention table in `docs/deployment/operations.md`, add:

```markdown
| Ban reports | 365 days. Each holds up to 500 log lines, about 100 KB. |
```

- [ ] **Step 4: Run the test, then commit**

Run: `pnpm --filter @gge/runner exec vitest run test/maintenance.test.ts`
Expected: PASS.

```bash
git add apps/runner/src/maintenance.ts apps/runner/test/maintenance.test.ts docs/deployment/operations.md
git commit -m "feat(runner): delete ban reports after a year"
```

---

### Task 6: Put reports in the player's data export

The player gets what concerns them. The proxy, the humanize flags, the runner's version and the admin's note are the operator's and stay out.

**Files:**
- Modify: `packages/contracts/src/data-export.ts`, `apps/api/src/services/data-export.ts`
- Test: `apps/api/test/self-service.test.ts`

- [ ] **Step 1: Write the failing test**

Add `banReports` to the file's `@gge/db` import, and inside `describe("downloading your data")`:

```ts
    test("the export has the player's ban reports without what belongs to the operator", async () => {
        const { player, account } = await playerWithHistory("bram", "BramKeep")
        const at = "2031-02-03T04:00:00.000Z"
        await api.db.insert(banReports).values({
            accountId: account.id, detectedAt: new Date(at), bannedUntil: null, lastPlayedAt: null, note: "SECRET-NOTE",
            snapshot: {
                version: 1, reason: "IS_BANNED", runnerVersion: "SECRET-VERSION", humanize: { secret_flag: true },
                plugins: { attackNomads: { horse: "2" } }, proxy: { id: account.id, label: "SECRET-PROXY", hostHint: "http://secret.test:1" },
                runs: [{ id: 1, startedAt: at, loggedInAt: null, endedAt: null, endReason: null, error: null }],
                problems: [{ hour: at, plugin: "attackNomads", command: "cra", error: "LORD_IS_USED", count: 4 }],
                logs: [{ ts: at, level: 2, message: "IS_BANNED", parts: null, plugin: null }],
            },
        })

        const data = await player.api.account.exportData()

        expect(data.banReports).toEqual([{
            accountId: account.id, detectedAt: new Date(at), lastPlayedAt: null, bannedUntil: null, reason: "IS_BANNED",
            plugins: { attackNomads: { horse: "2" } },
            runs: [{ id: 1, startedAt: at, loggedInAt: null, endedAt: null, endReason: null, error: null }],
            problems: [{ hour: at, plugin: "attackNomads", command: "cra", error: "LORD_IS_USED", count: 4 }],
            logs: [{ ts: at, level: 2, message: "IS_BANNED" }],
        }])
        expect(JSON.stringify(data)).not.toMatch(/SECRET|secret/)
    })
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @gge/api exec vitest run test/self-service.test.ts -t "ban reports"`
Expected: FAIL, `data.banReports` is undefined.

- [ ] **Step 3: Implement**

In `packages/contracts/src/data-export.ts`, import `BanSnapshot` from `./ban-reports.ts`, and after `problems`:

```ts
    /** What each account's bot was doing before a ban. The proxy and the runner's own settings are left out. */
    banReports: z.array(BanSnapshot.pick({ reason: true, plugins: true, runs: true, problems: true }).extend({
        accountId: z.uuid(),
        detectedAt: z.date(),
        lastPlayedAt: z.date().nullable(),
        bannedUntil: z.date().nullable(),
        logs: z.array(BanSnapshot.shape.logs.element.pick({ ts: true, level: true, message: true })),
    })),
```

In `apps/api/src/services/data-export.ts`, add `banReports` to the `@gge/db` import. Add `bans` at the end of the destructured results, and as the last entry of the `Promise.all`:

```ts
        ofAccounts(() => db.select({ accountId: banReports.accountId, detectedAt: banReports.detectedAt, lastPlayedAt: banReports.lastPlayedAt, bannedUntil: banReports.bannedUntil, snapshot: banReports.snapshot })
            .from(banReports).where(inArray(banReports.accountId, ids)).orderBy(asc(banReports.detectedAt))),
```

In the returned object, after `problems`:

```ts
        banReports: bans.map(({ snapshot: { reason, plugins, runs: before, problems: refused, logs: lines }, ...ban }) => ({
            ...ban, reason, plugins, runs: before, problems: refused, logs: lines.map(({ ts, level, message }) => ({ ts, level, message })),
        })),
```

- [ ] **Step 4: Run every check**

Run, one after another:
- `pnpm --filter @gge/api test`
- `pnpm typecheck`
- `pnpm lint`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts/src/data-export.ts apps/api/src/services/data-export.ts apps/api/test/self-service.test.ts
git commit -m "feat(api): the data export has the player's ban reports"
```

---

## After it ships

Starting a bot that is still banned finds the ban again and saves another report. The Bans page should group reports with the same `last_played_at`.

Within an hour of the deploy, check through Grafana's Postgres source that logins are stamped:

```sql
select count(*) filter (where logged_in_at is not null) as stamped, count(*) as runs
from bot_runs where started_at > now() - interval '1 hour';
```

Expected: `stamped` is above 0. `ban_reports` stays empty until the next ban, so only the tests prove that part until then.
