# Problem History Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every refusal the game sends, by hour and by the plugin that really caused it, so the admin Problems page has history to show when it is built.

**Architecture:** The bot worker reports each refusal with a `plugin` name. Two changes in bot-core make that name right: the shared attack queue marks everything sent during a plugin's turn as that plugin's, and other requests are named from the call stack. The runner then adds each refusal to a new hourly table in the transaction that already updates `bot_problems`.

**Tech Stack:** Node 22.18+, plain JavaScript in `packages/bot-core`, TypeScript elsewhere, Drizzle ORM on Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-admin-a-incident-control-design.md`, section 4.

**In scope:** collecting the data. **Not in scope:** `problems.list`, `problems.accounts` and the Problems page, which get their own plan. They change nothing here.

---

## Before you start

- Branch `feat/problem-history` from `docs/admin-design-specs`, so the specs and plans ship with this pull request. The PR target is `refactor/monorepo`. Never target `main`.
- Run `pnpm install --frozen-lockfile` once in a new worktree. The disk is often nearly full: check `df -h .` first, and never prune Docker volumes.
- Run one test command at a time. The machine is small.
- Tests start their own Postgres. If they can't find one, read `docs/development.md`, "Commands".
- Before each commit that changes code, run the project's `verify` skill. Docs and tests alone don't need it.
- End every commit message with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Files

| File | Change |
|---|---|
| `packages/bot-core/requestOwner.js` | New. Which plugin the running code is sending for. |
| `packages/bot-core/ggeBot.js` | `callerScript()` asks `requestOwner`, then the call stack. |
| `packages/bot-core/plugins/attack/attack.js` | The queue runs each turn as its plugin. |
| `packages/bot-core/test/fixtures/refused-plugin.cjs` | New. A small plugin for the test. |
| `packages/bot-core/test/game-refusals.test.mjs`, `test/attack-queue.test.mjs` | New tests. |
| `packages/contracts/src/worker-messages.ts` | Comment only. |
| `packages/db/src/schema.ts`, `packages/db/drizzle/` | Table `problem_hours`. |
| `apps/runner/src/store.ts` | Writes the hourly rows. |
| `apps/runner/src/maintenance.ts` | Deletes rows older than 15 days. |
| `apps/runner/test/store.test.ts`, `test/maintenance.test.ts` | New tests. |
| `docs/deployment/operations.md` | Retention table. |

---

### Task 1: Name the plugin behind a request

Today `callerScript()` returns the first script outside `ggeBot.js` on the call stack. For a request sent through `ask()` that is `chores`, and for one sent through `ClientCommands` it is `protocols`.

**Files:**
- Create: `packages/bot-core/requestOwner.js`
- Create: `packages/bot-core/test/fixtures/refused-plugin.cjs`
- Modify: `packages/bot-core/ggeBot.js:80-84`
- Test: `packages/bot-core/test/game-refusals.test.mjs`

- [ ] **Step 1: Write the fixture plugin**

The harness starts the real `ggeBot.js`, which loads this file as a plugin. `tsa` and `tsb` are made-up commands the test sends in to set it off.

```js
// packages/bot-core/test/fixtures/refused-plugin.cjs
const { xtHandler, sendXT } = require("../../ggeBot.js")
const { ask } = require("../../chores.js")
const { runAs } = require("../../requestOwner.js")

/** A request through the shared `ask`, whose own file is the nearest one on the stack. */
xtHandler.on("tsa", () => ask("txi", {}).catch(() => {}))

/** A request sent after a wait during another plugin's turn, as the attack queue runs one. */
xtHandler.on("tsb", () => runAs("attackKhan", async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
    await sendXT("cra", "{}")
}))
```

- [ ] **Step 2: Write the failing tests**

In `packages/bot-core/test/game-refusals.test.mjs`, give `loggedIn` a parameter:

```js
async function loggedIn(options) {
    bot = startBot(options)
    await bot.login()
    bot.xt("lli", 0)
    bot.keepAlive()
}
```

Add inside the existing `describe`:

```js
    const withPlugin = { plugins: { "refused-plugin": { state: true, filename: "packages/bot-core/test/fixtures/refused-plugin.cjs" } } }

    test("a request sent through a shared helper is put down to the plugin that used it", async () => {
        await loggedIn(withPlugin)
        bot.xt("tsa", 0)
        await bot.until(() => bot.sentXT("txi").length === 1)
        bot.xt("txi", code("COOLING_DOWN"))
        await bot.until(() => refusals().length === 1)
        expect(refusals()[0]).toMatchObject({ plugin: "refused-plugin", command: "txi", error: "COOLING_DOWN" })
    }, 15000)

    test("a request sent during a plugin's turn is put down to that plugin, also after a wait", async () => {
        await loggedIn(withPlugin)
        bot.xt("tsb", 0)
        await bot.until(() => bot.sentXT("cra").length === 1)
        bot.xt("cra", code("LORD_IS_USED"))
        await bot.until(() => refusals().length === 1)
        expect(refusals()[0]).toMatchObject({ plugin: "attackKhan", command: "cra", error: "LORD_IS_USED" })
    }, 15000)
```

- [ ] **Step 3: Run them and see them fail**

Run: `pnpm --filter @gge/bot-core exec vitest run test/game-refusals.test.mjs`
Expected: the two new tests FAIL, because `requestOwner.js` doesn't exist and the fixture can't load. The other tests pass.

- [ ] **Step 4: Write `requestOwner.js`**

```js
const { AsyncLocalStorage } = require("node:async_hooks")

/**
 * The plugin the running code sends requests for. Attacks go out from the shared attack.js, so the call stack can't say
 * whose they are; the attack queue does, for the length of each turn.
 */
const owner = new AsyncLocalStorage()

/** Runs `task` with every request it sends, also after a wait, put down to `plugin`. Returns what `task` returns. */
const runAs = (plugin, task) => owner.run(plugin, task)

/** The plugin named by the runAs this code runs in, or undefined outside one. */
const currentOwner = () => owner.getStore()

module.exports = { runAs, currentOwner }
```

- [ ] **Step 5: Use it in `ggeBot.js`**

Add beside the other requires at the top of the file:

```js
const { currentOwner } = require("./requestOwner.js")
```

Replace `callerScript` and its comment (lines 80-84):

```js
/** Plugins every bot runs, which other plugins send through. A request is put down to one only when nobody else is on the stack. */
const SHARED_PLUGINS = new Set(["attack", "commander", "skips", "misc", "ggeTracker"])

/**
 * Who a request is put down to: the plugin whose attack turn it is, else the nearest plugin on the call stack, else the
 * nearest script outside ggeBot.js; "ggeBot" for the bot's own requests.
 */
function callerScript() {
    const turnOf = currentOwner()
    if (turnOf)
        return turnOf
    const scripts = getCallSites(30).map(site => site.scriptName)
        .filter(file => file && !file.startsWith("node:"))
        .map(file => path.basename(file).replace(/\.[cm]?js$/, ""))
        .filter(name => name != "ggeBot")
    return scripts.find(name => Object.hasOwn(botConfig.plugins, name) && !SHARED_PLUGINS.has(name)) ?? scripts[0] ?? "ggeBot"
}
```

- [ ] **Step 6: Run the tests and see them pass**

Run: `pnpm --filter @gge/bot-core exec vitest run test/game-refusals.test.mjs`
Expected: PASS, including the existing test that expects `bot-worker`.

- [ ] **Step 7: Commit**

```bash
git add packages/bot-core/requestOwner.js packages/bot-core/ggeBot.js packages/bot-core/test/fixtures/refused-plugin.cjs packages/bot-core/test/game-refusals.test.mjs
git commit -m "fix(bot-core): put a refusal down to the plugin that caused it"
```

---

### Task 2: Run each attack turn as its plugin

All 11 places that call `waitToAttack` already pass their plugin's file (`__filename`, or `filename` in the four shared logic files). Marking the turn there covers the attack screen, the spies, the travel dialog and the `cra`.

**Files:**
- Modify: `packages/bot-core/plugins/attack/attack.js:30` and the queue's `run` (search for `attack = Promise.resolve()`)
- Test: `packages/bot-core/test/attack-queue.test.mjs`

- [ ] **Step 1: Write the failing test**

`engine()` clears the module cache and loads `attack.js`, so requiring `requestOwner.js` after it gives the same copy that `attack.js` uses.

```js
test("what a plugin's turn sends is put down to that plugin, also after it stepped out of the queue", async () => {
    vi.useFakeTimers()
    vi.spyOn(console, "log").mockImplementation(() => {})
    vi.spyOn(console, "debug").mockImplementation(() => {})
    const { waitToAttack } = engine()
    const { currentOwner } = require("../requestOwner.js")
    const seen = { attackNomads: [], attackKhan: [] }
    const attackAs = name => waitToAttack(async turn => {
        seen[name].push(currentOwner())
        await turn.outsideQueue(() => new Promise(resolve => setTimeout(resolve, 5000)))
        seen[name].push(currentOwner())
        return true
    }, `/bot/plugins/attack/${name}.js`)

    const both = Promise.all([attackAs("attackNomads"), attackAs("attackKhan")])
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await both

    expect(seen).toEqual({ attackNomads: ["attackNomads", "attackNomads"], attackKhan: ["attackKhan", "attackKhan"] })
    expect(currentOwner()).toBeUndefined()
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @gge/bot-core exec vitest run test/attack-queue.test.mjs`
Expected: FAIL, with `undefined` where the plugin names should be.

- [ ] **Step 3: Implement**

Beside `const { getCallSites } = require("node:util")`:

```js
const path = require("node:path")
const { runAs } = require("../../requestOwner.js")
```

If `path` is already declared in the file, keep the one that is there. In the queue's `run`, replace

```js
            attack = Promise.resolve().then(() => callback(turn))
```

with

```js
            attack = runAs(path.basename(plugin, ".js"), () => Promise.resolve().then(() => callback(turn)))
```

- [ ] **Step 4: Run the attack tests**

Run: `pnpm --filter @gge/bot-core exec vitest run test/attack-queue.test.mjs test/attack-engine.test.mjs test/attack-delay.test.mjs test/attack-spy.test.mjs test/attack-telemetry.test.mjs test/event-attacks.test.mjs test/fortress-hits.test.mjs test/towers-limits.test.mjs`
Expected: PASS.

- [ ] **Step 5: Correct the contract's comment**

In `packages/contracts/src/worker-messages.ts`, in the comment above `GameRefusal`, replace "`plugin` is the script that sent it" with "`plugin` is the plugin it was sent for, or the script that sent it when no plugin is known". Reflow the comment.

- [ ] **Step 6: Run the whole bot-core suite, then commit**

Run: `pnpm --filter @gge/bot-core test`
Expected: PASS.

```bash
git add packages/bot-core/plugins/attack/attack.js packages/bot-core/test/attack-queue.test.mjs packages/contracts/src/worker-messages.ts
git commit -m "fix(attack): put a refused attack, screen or spy trip down to its plugin"
```

---

### Task 3: Count refusals by hour

**Files:**
- Modify: `packages/db/src/schema.ts` (after `botProblems`)
- Create: `packages/db/drizzle/0047_problem_hours.sql` and its snapshot, by the generator
- Modify: `apps/runner/src/store.ts` (`upsertProblems`)
- Test: `apps/runner/test/store.test.ts`

- [ ] **Step 1: Add the table**

```ts
/**
 * How often the game refused one account's requests in each hour, for the admin app to see what is rising. bot_problems
 * holds only totals. The runner's own; kept PROBLEM_HISTORY_DAYS.
 */
export const problemHours = pgTable("problem_hours", {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    /** The start of the hour. */
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    accountId: uuid("account_id").notNull().references(() => gameAccounts.id, { onDelete: "cascade" }),
    plugin: text("plugin").notNull(),
    command: text("command").notNull(),
    error: text("error").notNull(),
    count: integer("count").notNull(),
}, t => [uniqueIndex("problem_hours_refusal").on(t.accountId, t.plugin, t.command, t.error, t.hour), index("problem_hours_hour").on(t.hour)])
```

- [ ] **Step 2: Generate the migration**

Run: `pnpm --filter @gge/db generate --name problem_hours`
Expected: `packages/db/drizzle/0047_problem_hours.sql`, `meta/0047_snapshot.json` and a journal entry. The SQL creates only `problem_hours`, its foreign key and its two indexes. If it changes anything else, stop: the schema and the last snapshot disagree. If another branch has taken 0047, use the number the generator gives.

- [ ] **Step 3: Write the failing tests**

In `apps/runner/test/store.test.ts`, add `problemHours` to the `@gge/db` import, and after the existing refusal tests add:

```ts
const hoursOf = async (id: string) => (await db.select().from(problemHours).where(eq(problemHours.accountId, id)).orderBy(asc(problemHours.hour), asc(problemHours.plugin)))
    .map(({ hour, plugin, count }) => ({ hour: hour.toISOString(), plugin, count }))

test("refusals add up within an hour, and the next hour starts its own count", async () => {
    const refuse = (plugin: string, at: string) => store.noteRefusal(accountId, { plugin, command: "cra", error: "LORD_IS_USED", at: Date.parse(at) })
    refuse("attackKhan", "2026-12-25T10:05:00Z")
    refuse("attackKhan", "2026-12-25T10:06:00Z")
    refuse("attackNomads", "2026-12-25T10:07:00Z")
    await store.flush()
    refuse("attackKhan", "2026-12-25T10:59:59Z")
    await store.flush()
    refuse("attackKhan", "2026-12-25T11:00:00Z")
    await store.flush()

    expect(await hoursOf(accountId)).toEqual([
        { hour: "2026-12-25T10:00:00.000Z", plugin: "attackKhan", count: 3 },
        { hour: "2026-12-25T10:00:00.000Z", plugin: "attackNomads", count: 1 },
        { hour: "2026-12-25T11:00:00.000Z", plugin: "attackKhan", count: 1 },
    ])
})
```

In the existing test "a refusal for an account deleted meanwhile is dropped, and the others are kept", add as its last line:

```ts
    expect(await hoursOf(accountId)).toEqual([{ hour: "1970-01-01T00:00:00.000Z", plugin: "attack", count: 1 }])
```

- [ ] **Step 4: Run them and see them fail**

Run: `pnpm --filter @gge/runner exec vitest run test/store.test.ts`
Expected: those two tests FAIL with an empty array.

- [ ] **Step 5: Implement**

In `apps/runner/src/store.ts`, add `problemHours` to the `@gge/db` import. Near `HISTORY_MS`, add:

```ts
const HOUR_MS = 60 * 60_000
const hourOf = (at: Date) => new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS)
```

In `upsertProblems`, straight after the `botProblems` insert and inside the same transaction:

```ts
            // A batch covers half a second, so its last refusal's hour stands for all of it.
            await tx.insert(problemHours).values(rows.map(({ accountId, plugin, command, error, count, lastAt }) => ({ hour: hourOf(lastAt), accountId, plugin, command, error, count })))
                .onConflictDoUpdate({
                    target: [problemHours.accountId, problemHours.plugin, problemHours.command, problemHours.error, problemHours.hour],
                    set: { count: sql`${problemHours.count} + excluded.count` },
                })
```

Extend the comment above `upsertProblems`: "Adds the batch's counts to each account's problems and to the hour's, then forgets all but the PROBLEMS_KEPT problems seen most lately. The hours are kept by age instead (maintenance.ts)."

- [ ] **Step 6: Run the tests, then commit**

Run: `pnpm --filter @gge/runner exec vitest run test/store.test.ts`
Expected: PASS.

```bash
git add packages/db/src/schema.ts packages/db/drizzle apps/runner/src/store.ts apps/runner/test/store.test.ts
git commit -m "feat(runner): count the game's refusals by hour"
```

---

### Task 4: Keep 15 days

**Files:**
- Modify: `apps/runner/src/maintenance.ts`
- Modify: `docs/deployment/operations.md`, "Disk"
- Test: `apps/runner/test/maintenance.test.ts`

- [ ] **Step 1: Write the failing test**

Add `problemHours` to the `@gge/db` import, then:

```ts
test("the hourly refusal counts are kept for 15 days", async () => {
    const add = (error: string, days: number) => ({ accountId, plugin: "attackKhan", command: "cra", error, count: 1, hour: ago("days", days) })
    await db.insert(problemHours).values([add("14d", 14), add("16d", 16)])
    await run()
    expect((await db.select().from(problemHours).where(eq(problemHours.accountId, accountId))).map(row => row.error)).toEqual(["14d"])
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @gge/runner exec vitest run test/maintenance.test.ts`
Expected: FAIL, both rows are still there.

- [ ] **Step 3: Implement**

Add `problemHours` to the import, a constant beside `RUN_RETENTION_DAYS`, and a prune after `bot_logs_over_cap`:

```ts
/** Two 7-day periods to compare, and the hour under way. */
export const PROBLEM_HISTORY_DAYS = 15
```

```ts
    { name: "problem_hours", run: () => purge(db, problemHours, lt(problemHours.hour, ago("days", PROBLEM_HISTORY_DAYS)), batch) },
```

In the retention table in `docs/deployment/operations.md`, under "Run history", add:

```markdown
| Refusals by hour | 15 days |
```

- [ ] **Step 4: Run the checks**

Run, one after another:
- `pnpm --filter @gge/runner test`
- `pnpm typecheck`
- `pnpm lint`

Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add apps/runner/src/maintenance.ts apps/runner/test/maintenance.test.ts docs/deployment/operations.md
git commit -m "feat(runner): keep 15 days of hourly refusal counts"
```

---

## After it ships

A few hours after the deploy, check through Grafana's Postgres source:

```sql
select plugin, command, error, sum(count) as refusals, count(distinct account_id) as accounts
from problem_hours group by 1, 2, 3 order by refusals desc limit 20;
```

Expected: `cra` rows name plugins such as `attackNomads`, and not `attack`. Old rows in `bot_problems` keep their old names, so a player may see the same refusal under both names for a while.
