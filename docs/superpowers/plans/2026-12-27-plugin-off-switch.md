# Plugin Off Switch Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin can turn one plugin off for every account, with a reason the players see, and turn it on again without losing anyone's settings.

**Architecture:** A `plugin_blocks` row wakes the runner through the existing `gge_desired` notification. `loadSpecs` leaves the blocked plugins out of each bot's spec, and the supervisor already restarts a bot whose plugins changed. The supervisor also starts to remember the two waits that protect a player, so these restarts can't log a bot in over someone who is playing. The API adds the reason to the player's catalog and banners, and the admin app gets a Control page.

**Tech Stack:** TypeScript on Node 22, Drizzle on Postgres, oRPC with zod, React with antd 6, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-25-admin-a-incident-control-design.md`, section 1, and the **Turn off plugin** button of section 4.

**How far this code was tried (2026-12-27):** Tasks 1 to 6 were written and run in a scratch checkout, and an independent review's findings are in. The new tests passed, typecheck and lint were clean for these files, and the wait test failed when the wait was taken out. Nobody has seen the screens in a browser yet, and the translations are not written.

---

## Before you start

- Branch `feat/plugin-off-switch` from `refactor/monorepo`, which is also the PR target. Never target `main`.
- The machine has four cores. Run at most two test commands at once, and only one that uses Postgres heavily.
- Before each commit that changes code, run the project's `verify` skill. Docs and tests alone don't need it.
- One runner test fails without these changes: `supervisor.test.ts`, "a worker's shop list is kept under its account's server". On a loaded machine others in that file time out now and then, a different one each time: the two kick tests and "an event bot that drops right after it logs in" did once each. Run the file again on its own before you look for a cause.
- A known fault, not from this work: the status `KICKED` is written without waiting, so it can land after "Paused: you're playing on another device" and hide it. The wait itself holds. The new tests check the timer, not the text.
- `pnpm dev` keeps the runner off. Never test this against the live game.

## Decisions the spec left open

| Question | Decision |
|---|---|
| Which plugins do part of another's work | Only `recruitTools`, which makes parts through `refineryToolsmith` even while that one is off. All 46 plugins a block can name were checked for loading another of them. The other hit, `attackStormForts` loading `meadReplaceStorm`, is commented out. |
| Where that map lives | `packages/contracts/src/plugin-blocks.ts`, not beside the runner's block logic as the spec says. The runner, the API and the player's banner all need it. |
| Two blocks that both stop one plugin | Its own block's reason shows, before the reason of the one it works through. |
| Changing the reason | It keeps the date and the admin of the first block. The audit log has each change. |
| How many bots restart | Accounts wanted running that have the plugin, or one it stops, on. A bot stopped by its schedule or plan is counted too, as is one another block already stops, so the dialog says "up to". |
| What ends a kept wait | A change of `playerKey` (login, server, event mode, plugins the player turned on), or Stop. A changed option doesn't, as it needs no new login. |
| Kick history | Earlier kicks still lengthen the next wait after a block. A player's own change clears them, as now. |
| A runner restart | The waits are in memory, so a deploy still loses them, as it does today. |
| Plugins that can't be blocked | Left out of the Control page. |
| The bar on every admin page | It names every blocked plugin and links to Control. An open page of a player who has the plugin off learns of a block when it next refetches, as only players who have it on are told. A player's banner can't be closed: it goes when the block does. |

## Not in this work

- Pausing the fleet, a server or a proxy (spec section 2), and bulk actions (section 3). The Control page is where the pauses will go.
- Blocking a plugin for some accounts only.

## Files

| File | Change |
|---|---|
| `packages/db/src/schema.ts`, `packages/db/drizzle/0049_plugin_blocks.sql` | Table and trigger |
| `packages/contracts/src/plugin-blocks.ts` | New. The map, which plugins the blocks stop, and the admin types |
| `packages/contracts/src/index.ts`, `plugins.ts`, `alerts.ts` | Procedures, `blocked` and `blockedPlugins` |
| `apps/runner/src/specs.ts`, `supervisor.ts` | Leaves plugins out; keeps the waits |
| `apps/api/src/services/plugin-blocks.ts` | New. List, block, unblock and what players see |
| `apps/api/src/services/alerts.ts`, `routers/admin.ts`, `routers/client.ts`, `errors.ts` | Wiring |
| `apps/admin/src/components/PluginBlock.tsx`, `RunnerWarning.tsx`, `pages/Control.tsx` | New. The buttons, the bar, the warning shared with Overview, the page |
| `apps/admin/src/components/AdminPage.tsx`, `main.tsx`, `pages/Overview.tsx`, `pages/Problems.tsx` | Navigation, route and the Problems button |
| `apps/client/src/alert-banners.ts`, `components/AlertBanners.tsx`, `pages/Module.tsx`, `realtime.ts` | Banner, notice and refetch |
| `packages/i18n/catalogs/*/{admin,client,errors}.json` | Texts |
| `apps/docs/src/data/internal-codes.ts`, `docs/deployment/operations.md` | Docs |

---

### Task 1: The table and the shared rules

- [ ] **Add the table**

```diff
+++ b/packages/db/src/schema.ts
@@ -228,4 +228,16 @@ export const pluginCatalog = pgTable("plugin_catalog", {
 })
 
+/**
+ * The plugins an admin turned off for every account. No foreign key to plugin_catalog: the runner rewrites the catalog
+ * at boot, and a block must survive that. Writing here wakes the runner (plugin_blocks_notify_desired).
+ */
+export const pluginBlocks = pgTable("plugin_blocks", {
+    pluginKey: text("plugin_key").primaryKey(),
+    /** Shown to players. */
+    reason: text("reason").notNull(),
+    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
+    createdAt: createdAt(),
+}, t => [check("plugin_blocks_reason_valid", sql`char_length(${t.reason}) between 1 and 300`)])
+
 export const gameItems = pgTable("game_items", {
     /** The item's wodID. */
```

- [ ] **Generate the migration**

Run: `cd packages/db && npx drizzle-kit generate --name plugin_blocks`
Expected: `drizzle/0049_plugin_blocks.sql`. If another migration took 0049, keep the number it gives.

- [ ] **Append the trigger by hand**, so the file reads:

`packages/db/drizzle/0049_plugin_blocks.sql`:

```sql
CREATE TABLE "plugin_blocks" (
	"plugin_key" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_blocks_reason_valid" CHECK (char_length("plugin_blocks"."reason") between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "plugin_blocks" ADD CONSTRAINT "plugin_blocks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Turning a plugin off or on again changes what every bot with it should run, so it wakes the runner.
CREATE TRIGGER plugin_blocks_notify_desired AFTER INSERT OR UPDATE OR DELETE ON plugin_blocks
    FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
```

- [ ] **Write the shared rules.** `packages/contracts/src/plugin-blocks.ts`:

```ts
import * as z from "zod"

/** Plugins that do part of another plugin's work even while that one is off, so blocking the first stops them too. */
export const RUNS_INSIDE: Record<string, string[]> = { refineryToolsmith: ["recruitTools"] }

export const PluginBlock = z.object({ reason: z.string(), since: z.date() })
export type PluginBlock = z.infer<typeof PluginBlock>

/** Every plugin the blocks stop. One stopped through another has that one's reason, unless it is blocked itself. */
export function blocksInForce(blocks: { pluginKey: string; reason: string; createdAt: Date }[]): Map<string, PluginBlock> {
    const own = blocks.map(b => [b.pluginKey, { reason: b.reason, since: b.createdAt }] as const)
    return new Map([...own.flatMap(([key, block]) => (RUNS_INSIDE[key] ?? []).map(inside => [inside, block] as const)), ...own])
}

export const BlockPlugin = z.object({ key: z.string().trim().min(1).max(100), reason: z.string().trim().min(1).max(300) })

export const AdminPlugin = z.object({
    key: z.string(),
    category: z.literal("attack").nullable(),
    /** Plugins that every bot or other plugins load, and ones no longer in this version, can't be blocked. */
    blockable: z.boolean(),
    /** False for a block whose plugin left the catalog in a release. */
    inCatalog: z.boolean(),
    /** Accounts with it on. */
    enabled: z.number().int(),
    /** The accounts wanted running that a block or its removal logs in again: those with it, or a plugin it stops, on. */
    running: z.number().int(),
    /** The plugins a block of this one stops as well. */
    alsoStops: z.array(z.string()),
    block: PluginBlock.extend({ by: z.string().nullable() }).nullable(),
})
export type AdminPlugin = z.infer<typeof AdminPlugin>
```

- [ ] **Add the procedures and fields**

```diff
+++ b/packages/contracts/src/alerts.ts
@@ -37,4 +37,6 @@ export const Alerts = z.object({
     /** Enough points to redeem `days` days of `planId`, until the player closes it; it shows again when they earn more. */
     points: z.object({ balance: z.number().int(), cost: z.number().int(), days: z.number().int(), planId: z.enum(PLAN_IDS) }).nullable(),
+    /** Plugins an admin turned off that this player has on for any account. */
+    blockedPlugins: z.array(z.object({ key: z.string(), reason: z.string() })),
     /** Live now, not closed by this player; critical first, then newest. */
     announcements: z.array(PlayerAnnouncement),
+++ b/packages/contracts/src/index.ts
@@ -13,4 +13,5 @@ import { DiscordEventAlerts } from "./discord-events.ts"
 import { DiscordChannelId, DiscordChannelVerification, DiscordStatusChannel, VerifiedDiscordChannels } from "./discord-status.ts"
 import { GameItem, GameItemKind } from "./game-items.ts"
+import { AdminPlugin, BlockPlugin } from "./plugin-blocks.ts"
 import { AttackPluginCap, PluginCatalogEntry } from "./plugins.ts"
 import { Notification, NotificationPrefs } from "./notifications.ts"
@@ -46,4 +47,5 @@ export * from "./plugin-checks.ts"
 export * from "./rift.ts"
 export * from "./worker-messages.ts"
+export * from "./plugin-blocks.ts"
 export * from "./plugins.ts"
 export * from "./proxies.ts"
@@ -331,4 +333,12 @@ export const adminContract = {
         accounts: oc.input(ProblemAccountsInput).output(z.array(ProblemAccount)),
     },
+    /** Turning a plugin off for every account, and on again. Each player's own setting is kept. */
+    plugins: {
+        list: oc.output(z.array(AdminPlugin)),
+        /** Blocking a blocked plugin changes its reason. Refused with PLUGIN_NOT_BLOCKABLE for one that can't be. */
+        block: oc.input(BlockPlugin).output(z.void()),
+        /** Removing a block that isn't there changes nothing. */
+        unblock: oc.input(BlockPlugin.pick({ key: true })).output(z.void()),
+    },
     /** Every ban the runner met. One it saved no report for is listed with what its run says. */
     bans: {
+++ b/packages/contracts/src/plugins.ts
@@ -1,3 +1,4 @@
 import * as z from "zod"
+import { PluginBlock } from "./plugin-blocks.ts"
 import { ArmyMode, AutofillSource, SkipTypes, WavePlan } from "./army.ts"
 import { MAX_COMMANDERS, PluginCheckDef } from "./plugin-checks.ts"
@@ -228,4 +229,6 @@ export const PluginCatalogEntry = z.object({
      */
     eventOnly: z.number().int().min(0).optional(),
+    /** An admin turned it off for every account. Only the player app's catalog says so. */
+    blocked: PluginBlock.optional(),
 })
 
```

- [ ] **Typecheck:** `pnpm --filter @gge/contracts --filter @gge/db typecheck`. Expected: no errors. The API doesn't typecheck until Task 4, so Tasks 1 to 4 are one commit.

### Task 2: The runner leaves blocked plugins out

- [ ] **Write the failing tests.** They cover Tasks 2 and 3. `apps/runner/test/plugin-blocks.test.ts`:

```ts
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import { eq } from "drizzle-orm"
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, test } from "vitest"
import type { PluginCatalogEntry } from "@gge/contracts"
import { generateSealKeyPair, openSealed, sealFor } from "@gge/crypto"
import { botStatus, createDb, gameAccounts, pluginBlocks, pluginSettings, servers, users, type Db } from "@gge/db"
import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
import { loadSpecs } from "../src/specs.ts"
import { createStore } from "../src/store.ts"
import { Supervisor } from "../src/supervisor.ts"

const fakeBot = fileURLToPath(new URL("./fixtures/fake-bot.mjs", import.meta.url))
const keys = generateSealKeyPair()
const plugin = (key: string, more: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({ key, force: false, hidden: false, options: [], ...more })
const catalog = [plugin("skips", { force: true }), plugin("refineryToolsmith"), plugin("recruitTools"), plugin("feast"), ...[1, 2].map(n => plugin(`attack${n}`, { category: "attack" }))]
const registry: PluginRegistry = { catalog, filenames: new Map(catalog.map(e => [e.key, `plugins/${e.key}`])) }

let db: Db
let ownerId: string
let supervisor: Supervisor
let spawned: Record<string, unknown>[]
let store: ReturnType<typeof createStore>

beforeAll(async () => {
    db = createDb(inject("databaseUrl"))
    await db.insert(servers).values({ id: 26, label: "India 1", wsHost: "in1.test", zone: "EmpireEx_26" }).onConflictDoNothing()
})
afterAll(() => db.$pool.end())
beforeEach(async () => {
    const [owner] = await db.insert(users).values({ username: `blocks-${Math.random().toString(36).slice(2)}`, passwordHash: "x", maxBots: 50, attackPluginCap: "4" }).returning()
    ownerId = owner!.id
    store = createStore(db, { flushMs: 20 })
    spawned = []
    supervisor = new Supervisor({
        spawn: workerData => { spawned.push(workerData); return new Worker(fakeBot, { workerData }) },
        store, openSealed: sealed => openSealed(keys.privateKey, sealed), renderLog: String, ggeConfig: {}, startGapMs: 10, maxAccounts: 10,
        logger: { warn() {}, error() {} }, waits: { loginGapMs: 1 },
    })
})
afterEach(async () => {
    await supervisor.stopAll("deploy")
    await store.flush()
    await db.delete(pluginBlocks)
    await db.delete(users).where(eq(users.id, ownerId))
})

async function account(name: string, plugins: string[], externalEvent = false) {
    const [row] = await db.insert(gameAccounts).values({ ownerId, name, externalEvent, serverId: 26, passwordSealed: sealFor(keys.publicKey, `pw-${name}`), desiredState: "running" }).returning()
    if (plugins.length)
        await db.insert(pluginSettings).values(plugins.map(pluginKey => ({ accountId: row!.id, pluginKey, enabled: true, options: {} })))
    return row!.id
}
const block = (pluginKey: string) => db.insert(pluginBlocks).values({ pluginKey, reason: "Too many refusals" })
const reconcile = async () => supervisor.reconcile(await loadSpecs(db, registry))
const settle = (ms = 300) => new Promise(r => setTimeout(r, ms))
const status = async (id: string) => (await db.select().from(botStatus).where(eq(botStatus.accountId, id)))[0]
/** Its worker is gone and a timer holds the next login. The status text isn't checked: its writes can land out of order. */
const waiting = (id: string, logins = 1) => spawned.length === logins && !supervisor.bots.get(id)?.worker && !!supervisor.bots.get(id)?.retryTimer
async function until(check: () => Promise<unknown> | unknown) {
    await expect.poll(async () => Boolean(await check()), { timeout: 5000, interval: 20 }).toBe(true)
}

test("a blocked plugin is left out, with any plugin that runs its work, and the player's settings stay", async () => {
    const id = await account("ok-specs", ["refineryToolsmith", "recruitTools", "feast"])
    const before = (await loadSpecs(db, registry)).specs.get(id)!
    await block("refineryToolsmith")
    const after = (await loadSpecs(db, registry)).specs.get(id)!

    expect(Object.keys(before.plugins).sort()).toEqual(["feast", "recruitTools", "refineryToolsmith", "skips"])
    expect(Object.keys(after.plugins).sort()).toEqual(["feast", "skips"])
    expect([after.playerKey, after.restartKey]).toEqual([before.playerKey, before.restartKey])
    expect(await db.select().from(pluginSettings).where(eq(pluginSettings.accountId, id))).toMatchObject([1, 2, 3].map(() => ({ enabled: true })))
    await db.delete(pluginBlocks)
    expect((await loadSpecs(db, registry)).specs.get(id)!.plugins).toEqual(before.plugins)
})

test("a blocked attack plugin still counts toward the cap", async () => {
    const capped = { ...registry, catalog: [...catalog, ...[3, 4, 5].map(n => plugin(`attack${n}`, { category: "attack" }))] }
    const id = await account("ok-cap", [1, 2, 3, 4, 5].map(n => `attack${n}`))
    await block("attack1")
    expect((await loadSpecs(db, capped)).specs.get(id)!.refusal).toBeDefined()
})

test("a block restarts a running bot without the plugin, and lifting it brings the plugin back", async () => {
    const id = await account("ok-running", ["feast"])
    await reconcile()
    await until(async () => (await status(id))?.actualState === "running")
    await block("feast")
    await reconcile()
    await until(() => spawned.length === 2)
    expect(spawned[1]!.plugins).not.toHaveProperty("feast")
    await until(async () => (await status(id))?.actualState === "running")
    await db.delete(pluginBlocks)
    await reconcile()
    await until(() => spawned.length === 3)
    expect(spawned[2]!.plugins).toHaveProperty("feast")
})

test("a block and its removal don't log a bot in over a player on another device; the player's own change does", async () => {
    const id = await account("kicked-held", ["feast"])
    await reconcile()
    await until(() => waiting(id))
    await block("feast")
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(1)
    expect(waiting(id)).toBe(true)
    await db.delete(pluginBlocks)
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(1)

    await db.update(pluginSettings).set({ enabled: false }).where(eq(pluginSettings.accountId, id))
    await reconcile()
    await until(() => spawned.length === 2)
})

test("an event twin's block doesn't log its main account in over a player on another device", async () => {
    await account("mainkicked-twin", ["feast"], true)
    await reconcile()
    await until(() => supervisor.running === 1 && spawned.length === 2)
    const main = await account("mainkicked-twin", ["recruitTools"])
    await reconcile()
    await until(() => waiting(main, 3))

    await block("feast")
    await reconcile()
    await settle()
    expect(spawned).toHaveLength(3)
})

test("a block that lands after the kick but before the worker has exited still waits", async () => {
    const id = await account("kickedslow-x", ["feast"])
    await reconcile()
    await until(() => supervisor.bots.get(id)?.failure)
    await block("feast")
    await reconcile()
    await until(() => waiting(id))
    await settle()
    expect(spawned).toHaveLength(1)
})

test("a block that lands while a bot is logging in still reaches it", async () => {
    const holdLogin = store.holdLogin.bind(store)
    let saving = 0
    store.holdLogin = async (...args) => { saving++; await settle(); return holdLogin(...args) }
    const id = await account("ok-logging-in", ["feast"])
    await reconcile()
    await until(() => saving === 1)
    await block("feast")
    await reconcile()
    await until(async () => (await status(id))?.actualState === "running")
    expect(spawned.at(-1)!.plugins).not.toHaveProperty("feast")
})

test("a player's Stop and Start ends the wait", async () => {
    const id = await account("kicked-stopped", ["feast"])
    await reconcile()
    await until(() => waiting(id))
    await db.update(gameAccounts).set({ desiredState: "stopped" }).where(eq(gameAccounts.id, id))
    await reconcile()
    await db.update(gameAccounts).set({ desiredState: "running" }).where(eq(gameAccounts.id, id))
    await reconcile()
    await until(() => spawned.length === 2)
})
```

The fake bot gets two more behaviours:

```diff
+++ b/apps/runner/test/fixtures/fake-bot.mjs
@@ -4,5 +4,7 @@ import { parentPort, workerData } from "node:worker_threads"
 const post = message => parentPort.postMessage(message)
 const later = (ms, fn) => setTimeout(fn, ms)
-const mode = workerData.name.split("-")[0]
+const prefix = workerData.name.split("-")[0]
+// Kicked on the main server only: its event twin and that twin's probe, which has no plugins, run.
+const mode = prefix === "mainkicked" ? workerData.externalEvent || !Object.keys(workerData.plugins).length ? "ok" : "kicked" : prefix
 const SLOW_LOGIN_MS = 300
 
@@ -154,4 +156,9 @@ switch (mode) {
         later(20, () => process.exit(0))
         break
+    case "kickedslow":
+        // Says it was kicked, and closes its socket a while before it exits.
+        later(10, () => post([20, { state: "error", reason: "KICKED" }]))
+        later(400, () => process.exit(0))
+        break
     case "kicked":
         later(10, () => post([14]))
```

- [ ] **Run:** `cd apps/runner && npx vitest run test/plugin-blocks.test.ts`. Expected: the tests about blocks fail, because the plugin is still in the spec.

- [ ] **Change `loadSpecs`.** The attack cap counts from `saved`, so a blocked plugin still counts and nothing more is needed for it.

```diff
+++ b/apps/runner/src/specs.ts
@@ -2,8 +2,8 @@ import { createHash } from "node:crypto"
 import { and, eq, inArray } from "drizzle-orm"
 import {
-    NO_PROXY_FREE, ManualPlan, TOO_MANY_ATTACK_PLUGINS, attackPluginLimit, effectivePluginConfig, enabledAttackPlugins, scheduleState, storedSchedule, withLatestItems,
+    NO_PROXY_FREE, ManualPlan, blocksInForce, TOO_MANY_ATTACK_PLUGINS, attackPluginLimit, effectivePluginConfig, enabledAttackPlugins, scheduleState, storedSchedule, withLatestItems,
     type OptionValue, type PluginCatalogEntry, type PluginSettings,
 } from "@gge/contracts"
-import { appSettings, botStatus, gameAccounts, latestItemVersions, loadPlanOwners, planOwnerColumns, pluginSettings, servers, users, virtualPresets, type Db } from "@gge/db"
+import { appSettings, botStatus, gameAccounts, latestItemVersions, loadPlanOwners, planOwnerColumns, pluginBlocks, pluginSettings, servers, users, virtualPresets, type Db } from "@gge/db"
 import type { PluginRegistry } from "@gge/bot-core/pluginRegistry.mts"
 import { planStanding } from "./plan.ts"
@@ -32,4 +32,9 @@ export type BotSpec = {
      */
     restartKey: string
+    /**
+     * What the player chose: the login, and the plugins they turned on, also ones an admin blocked. Only a change here
+     * ends a wait that protects the player, so a block or a proxy move doesn't log a bot in over them.
+     */
+    playerKey: string
     /** Changes here are pushed into the running worker. */
     optionsKey: string
@@ -89,4 +94,6 @@ export async function loadSpecs(db: Db, registry: PluginRegistry, now = new Date
     const latest = ids.length ? await latestItemVersions(db) : new Map<number, number>()
 
+    const blocked = blocksInForce(await db.select().from(pluginBlocks))
+
     const ownerIds = [...new Set(rows.map(r => r.account.ownerId))]
     const presets = ownerIds.length ? await db.select().from(virtualPresets).where(inArray(virtualPresets.ownerId, ownerIds)) : []
@@ -103,5 +110,8 @@ export async function loadSpecs(db: Db, registry: PluginRegistry, now = new Date
         const plugins: WorkerPlugins = {}
         const plans = new Map(presets.filter(p => p.ownerId === account.ownerId).map(p => [p.id, p.plan]))
-        for (const [key, config] of Object.entries(effectivePluginConfig(registry.catalog, saved))) {
+        const chosen = effectivePluginConfig(registry.catalog, saved)
+        for (const [key, config] of Object.entries(chosen)) {
+            if (blocked.has(key))
+                continue
             const filename = registry.filenames.get(key)
             const eventOnly = registry.catalog.find(entry => entry.key === key)?.eventOnly
@@ -126,4 +136,5 @@ export async function loadSpecs(db: Db, registry: PluginRegistry, now = new Date
                 proxy && [proxy.id, sha256(proxy.urlSealed)],
             ]),
+            playerKey: JSON.stringify([account.name, server.id, account.externalEvent, sha256(account.passwordSealed), Object.keys(chosen).sort()]),
             optionsKey: JSON.stringify(plugins),
             statusChannel,
```

- [ ] **Run the tests again.** Expected: the spec, cap and restart tests pass. The ones about waits, and the one about a block during a login, still fail.

### Task 3: The supervisor keeps the player's waits

Today a restart clears the timer of a bot that is waiting for its player, so any block would log it in at once. `holds` keeps the end of the wait per account, and `loginWait`, which every start asks, honours it. The plan's review found three more ways past a wait or a block, and this code closes them:

- An event twin that restarts looks up its server with a login on the main server. It now keeps its main account's wait too.
- A block can land after the game kicked the bot and before its worker exits. The exit then counted as a restart and made no wait. It makes one now, unless the player's own change caused the restart.
- A block can land while a bot saves its next login. It then started with the old plugins, and nothing restarted it. The start now gives up and asks for a new one.

- [ ] **Change the supervisor**

```diff
+++ b/apps/runner/src/supervisor.ts
@@ -142,4 +142,6 @@ class LoginNotSaved extends Error {
 }
 
+const pluginKeys = (plugins: BotSpec["plugins"]) => JSON.stringify(Object.keys(plugins).sort())
+
 /**
  * Whether the account's plugins changed in a way only a new worker can follow: one was turned on, or one was turned off
@@ -167,7 +169,12 @@ export const LIVENESS = { intervalMs: 30_000, staleMs: 90_000, maxLagMs: 15_000
 export const GIVE_UP = { failures: 8, minAgeMs: 30 * 60_000, outageWindowMs: 10 * 60_000, outageMinBots: 5, outageShare: 0.5 }
 
+/** `login` is the game account's loginKey. */
+type Hold = { until: number; blame: "player" | "inGame"; why: string; playerKey: string; login: string }
+
 type Bot = {
     spec: BotSpec
     worker?: WorkerLike
+    /** The playerKey the current worker started with. */
+    startedFor?: string
     /** The plugins the current worker loaded when it started. */
     loaded?: Set<string>
@@ -314,4 +321,9 @@ export class Supervisor {
      */
     private readonly streaks = new Map<string, { count: number; since: number; restartKey: string }>()
+    /**
+     * Waits that protect a player: they are playing on another device, or something in the game needs them. One outlives
+     * the bot's restarts, so an admin's block can't log a bot in over them, and ends when the player changes something.
+     */
+    private readonly holds = new Map<string, Hold>()
     /** Sleeping accounts whose stale error is being cleared right now. */
     private readonly clearing = new Set<string>()
@@ -405,4 +417,7 @@ export class Supervisor {
             if (!specs.has(id) && !sleeping.has(id))
                 this.streaks.delete(id)
+        for (const [id, hold] of this.holds)
+            if (!sleeping.has(id) && specs.get(id)?.playerKey !== hold.playerKey)
+                this.holds.delete(id)
         for (const id of this.atCapacity)
             if (!specs.has(id))
@@ -436,6 +451,7 @@ export class Supervisor {
                 this.enqueue(spec.accountId)
             } else if (bot.spec.restartKey !== spec.restartKey || reloads(bot, spec)) {
+                // Earlier kicks still lengthen the next wait, unless the player changed something.
+                bot.reconnects = bot.spec.playerKey === spec.playerKey ? bot.reconnects.filter(r => r.blame === "player") : []
                 bot.spec = spec
-                bot.reconnects = []
                 this.track(this.restart(bot))
             } else if (bot.spec.optionsKey !== spec.optionsKey) {
@@ -639,9 +655,10 @@ export class Supervisor {
             this.deps.actionFeed?.seed(id, actions)
         const { plugins } = bot.spec
+        const replugged = () => pluginKeys(bot.spec.plugins) !== pluginKeys(plugins)
         workerData = { ...workerData, plugins, ...(attackHistory && { attackHistory }), ...(wheelSpins !== undefined && { wheelSpins }), ...(pluginMemory && { pluginMemory }) }
 
         let worker: WorkerLike | undefined
         try {
-            worker = await this.logIn(spec, workerData, superseded)
+            worker = await this.logIn(spec, workerData, () => superseded() || replugged())
         } catch (error) {
             if (!(error instanceof LoginNotSaved))
@@ -649,7 +666,12 @@ export class Supervisor {
             return superseded() ? undefined : this.notSaved(bot, error)
         }
-        if (!worker)
+        if (!worker) {
+            // The new plugins may have come without a restart of their own, so this start asks for the next one.
+            if (!superseded())
+                this.enqueue(id)
             return
+        }
         bot.worker = worker
+        bot.startedFor = bot.spec.playerKey
         bot.loaded = new Set(Object.keys(plugins))
         bot.finished = new Set()
@@ -860,4 +882,7 @@ export class Supervisor {
             if (intended !== "restart" && !bot.terminal)
                 await this.deps.store.setStatus(bot.spec.accountId, stoppedBy(intended))
+            // Kicked just before a restart that isn't the player's: the next start waits for them all the same.
+            if (intended === "restart" && failure && bot.startedFor === bot.spec.playerKey)
+                this.holdFor(bot, failure.message)
             return
         }
@@ -906,4 +931,5 @@ export class Supervisor {
             return this.giveUpOn(bot, counted + 1, why, `${counted + 1} failures within an hour`)
         const delayMs = Math.max(policy.delayMs(recent), this.untilNextLogin(bot.spec))
+        this.holdFor(bot, why, delayMs)
         recent.push({ at: now, blame })
         this.say(bot, policy.line(recent.length, delayMs))
@@ -911,4 +937,19 @@ export class Supervisor {
     }
 
+    /** Keeps the wait after `why`, if it is one that protects the player. */
+    private holdFor(bot: Bot, why: string, delayMs?: number) {
+        const blame = blameFor(why)
+        if (blame !== "player" && blame !== "inGame")
+            return
+        const { accountId, playerKey } = bot.spec
+        this.holds.set(accountId, { until: this.now() + (delayMs ?? this.policies[blame].delayMs(bot.reconnects)), blame, why, playerKey, login: loginKey(bot.spec) })
+    }
+
+    /** The wait a start has to keep. An event twin also keeps its main account's, as its probe may log in to the main server. */
+    private holdOn({ accountId, externalEvent, ...login }: BotSpec) {
+        const mains = externalEvent ? [...this.holds.values()].filter(h => h.blame === "player" && h.login === loginKey(login)) : []
+        return [this.holds.get(accountId), ...mains].filter(h => h !== undefined).toSorted((a, b) => b.until - a.until)[0]
+    }
+
     /** When the maintenance on this account's game server ends, or undefined when there is none or it can't be told. */
     private async maintenanceEnd(bot: Bot) {
@@ -946,4 +987,9 @@ export class Supervisor {
             bot.maintenance = undefined
         }
+        const hold = this.holdOn(bot.spec)
+        // A timer may fire a moment early, so a wait with under a second left is over.
+        if (hold && hold.until - now > 1000)
+            return { ms: hold.until - now, status: this.policies[hold.blame].status(hold.why, hold.until - now) }
+        this.holds.delete(bot.spec.accountId)
         await this.readLogins()
         const gap = (ms: number): { ms: number; status: StatusPatch } => ({ ms, status: { actualState: "starting", lastError: `Logging in in ${seconds(ms)}s; logins of one account are at least a minute apart` } })
```

- [ ] **Run:** `cd apps/runner && npx vitest run test/plugin-blocks.test.ts test/supervisor.test.ts`. Expected: only the shop-list test fails.

### Task 4: The API

- [ ] **Write the failing tests.** `apps/api/test/plugin-blocks.test.ts`:

```ts
import { afterAll, afterEach, beforeAll, expect, test } from "vitest"
import { eq } from "drizzle-orm"
import { userChannel } from "@gge/contracts"
import { auditLog, centrifugoOutbox, gameAccounts, pluginBlocks, pluginCatalog, pluginSettings } from "@gge/db"
import { startApi, type Api } from "./harness.ts"

let api: Api
let admin: Awaited<ReturnType<Api["signedInAdmin"]>>
let player: Awaited<ReturnType<Api["player"]>>
let other: Awaited<ReturnType<Api["player"]>>
let ownerId: string, otherId: string
const codeOf = async (promise: Promise<unknown>) => promise.then(() => "ok", (e: { code: string; data?: { code?: string } }) => e.data?.code ?? e.code)
const KEYS = ["refineryToolsmith", "recruitTools", "feast"]

beforeAll(async () => {
    api = await startApi()
    admin = await api.signedInAdmin()
    player = await api.player("crafter")
    other = await api.player("bystander")
    ownerId = (await admin.api.users.list({ search: "crafter" })).items[0]!.id
    otherId = (await admin.api.users.list({ search: "bystander" })).items[0]!.id
    await api.db.delete(pluginCatalog)
    await api.db.insert(pluginCatalog).values([...KEYS.map(key => ({ key })), { key: "skips", force: true }, { key: "stock", hidden: true }])
})
afterEach(async () => { await api.db.delete(gameAccounts); await api.db.delete(pluginBlocks); await api.db.delete(auditLog); await api.db.delete(centrifugoOutbox) })
afterAll(() => api.close())

async function account(owner: string, name: string, plugins: Record<string, boolean>, desiredState: "running" | "stopped" = "running") {
    const [row] = await api.db.insert(gameAccounts).values({ ownerId: owner, name, serverId: 26, passwordSealed: Buffer.from("x"), desiredState }).returning()
    await api.db.insert(pluginSettings).values(Object.entries(plugins).map(([pluginKey, enabled]) => ({ accountId: row!.id, pluginKey, enabled })))
}
const entry = async (key: string) => (await admin.api.plugins.list()).find(p => p.key === key)

test("the list counts the accounts with a plugin on and the running ones a block would log in again", async () => {
    await account(ownerId, "both", { refineryToolsmith: true, recruitTools: true })
    await account(ownerId, "tools", { recruitTools: true, refineryToolsmith: false })
    await account(ownerId, "stopped", { refineryToolsmith: true }, "stopped")

    expect(await entry("refineryToolsmith")).toEqual({ key: "refineryToolsmith", category: null, blockable: true, inCatalog: true, enabled: 2, running: 2, alsoStops: ["recruitTools"], block: null })
    expect(await entry("skips")).toMatchObject({ blockable: false })
    expect(await entry("stock")).toMatchObject({ blockable: false })
})

test("a block shows its reason to the players who have the plugin on, also through the plugin that runs it", async () => {
    await account(ownerId, "tools", { recruitTools: true })
    await account(otherId, "none", { feast: true, recruitTools: false })
    await admin.api.plugins.block({ key: "refineryToolsmith", reason: " Being fixed " })

    expect(await entry("refineryToolsmith")).toMatchObject({ block: { reason: "Being fixed", by: "boss" } })
    expect((await player.api.alerts.list()).blockedPlugins).toEqual([{ key: "recruitTools", reason: "Being fixed" }])
    expect((await other.api.alerts.list()).blockedPlugins).toEqual([])
    const catalog = await other.api.plugins.catalog()
    expect(catalog.filter(e => e.blocked).map(e => [e.key, e.blocked!.reason])).toEqual([["recruitTools", "Being fixed"], ["refineryToolsmith", "Being fixed"]])
    const told = (await api.db.select().from(centrifugoOutbox)).map(row => row.payload as { channel?: string; data?: { kind?: string } }).filter(p => p.data?.kind === "alerts")
    expect(told.map(p => p.channel)).toEqual([userChannel(ownerId)])

    await admin.api.plugins.block({ key: "refineryToolsmith", reason: "Fixed tomorrow" })
    expect(await entry("refineryToolsmith")).toMatchObject({ block: { reason: "Fixed tomorrow" } })
    await admin.api.plugins.unblock({ key: "refineryToolsmith" })
    await admin.api.plugins.unblock({ key: "refineryToolsmith" })
    expect((await player.api.alerts.list()).blockedPlugins).toEqual([])
    expect((await api.db.select().from(auditLog).where(eq(auditLog.targetType, "plugin")).orderBy(auditLog.id)).map(row => row.action)).toEqual(["admin.plugin.block", "admin.plugin.block", "admin.plugin.unblock"])
})

test("a plugin that others need, an unknown one and an empty reason are refused, and so is a player", async () => {
    for (const key of ["skips", "stock", "nothing"])
        expect(await codeOf(admin.api.plugins.block({ key, reason: "x" }))).toBe("PLUGIN_NOT_BLOCKABLE")
    expect(await codeOf(admin.api.plugins.block({ key: "feast", reason: "  " }))).toBe("BAD_REQUEST")
    const asAdminApp = api.admin()
    for (const [k, v] of player.jar) asAdminApp.jar.set(k, v)
    expect(await codeOf(asAdminApp.api.plugins.list())).toBe("SIGN_IN_REQUIRED")
    expect(await codeOf(asAdminApp.api.plugins.block({ key: "feast", reason: "x" }))).toBe("SIGN_IN_REQUIRED")
    expect(await codeOf(asAdminApp.api.plugins.unblock({ key: "feast" }))).toBe("SIGN_IN_REQUIRED")
})

test("a block whose plugin left the catalog is still listed and can be removed", async () => {
    await api.db.insert(pluginBlocks).values({ pluginKey: "gone", reason: "Old" })
    expect(await entry("gone")).toMatchObject({ inCatalog: false, blockable: false, block: { reason: "Old", by: null } })
    await admin.api.plugins.unblock({ key: "gone" })
    expect(await entry("gone")).toBeUndefined()
})
```

- [ ] **Run:** `cd apps/api && npx vitest run test/plugin-blocks.test.ts`. Expected: FAIL, the procedures don't exist.

- [ ] **Write the service.** The block, its audit entry and the players' events are one transaction. `apps/api/src/services/plugin-blocks.ts`:

```ts
import { and, asc, eq, inArray, sql } from "drizzle-orm"
import { gameAccounts, pluginBlocks, pluginCatalog, pluginSettings, publishMany, users, type Db } from "@gge/db"
import { RUNS_INSIDE, blocksInForce, userChannel, type AdminPlugin, type BlockPlugin, type PluginCatalogEntry, type UserEvent } from "@gge/contracts"
import { fail } from "../errors.ts"
import { loadCatalog } from "./accounts.ts"
import { audit } from "./audit.ts"

type Reader = Pick<Db, "select" | "selectDistinct">

export async function listPlugins(db: Reader): Promise<AdminPlugin[]> {
    const [catalog, blocks, on] = await Promise.all([
        db.select({ key: pluginCatalog.key, category: pluginCatalog.category, force: pluginCatalog.force, hidden: pluginCatalog.hidden }).from(pluginCatalog).orderBy(asc(pluginCatalog.key)),
        db.select({ key: pluginBlocks.pluginKey, reason: pluginBlocks.reason, since: pluginBlocks.createdAt, by: users.username })
            .from(pluginBlocks).leftJoin(users, eq(users.id, pluginBlocks.createdBy)).orderBy(asc(pluginBlocks.pluginKey)),
        db.select({ key: pluginSettings.pluginKey, accountId: pluginSettings.accountId, wanted: sql<boolean>`${gameAccounts.desiredState} = 'running'` })
            .from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId)).where(eq(pluginSettings.enabled, true)),
    ])
    const blockOf = new Map(blocks.map(({ key, ...block }) => [key, block]))
    const known = new Set(catalog.map(entry => entry.key))
    const entries = [...catalog, ...blocks.filter(b => !known.has(b.key)).map(b => ({ key: b.key, category: null, force: false, hidden: false }))]
    return entries.map(({ key, category, force, hidden }) => {
        const alsoStops = RUNS_INSIDE[key] ?? []
        const stopped = new Set([key, ...alsoStops])
        return {
            key, category: category === "attack" ? "attack" : null, inCatalog: known.has(key), blockable: known.has(key) && !force && !hidden,
            enabled: on.filter(row => row.key === key).length,
            running: new Set(on.filter(row => row.wanted && stopped.has(row.key)).map(row => row.accountId)).size,
            alsoStops, block: blockOf.get(key) ?? null,
        }
    })
}

/** Tells the players who have the plugin, or one it stops, on for any account. */
async function tellPlayers(tx: Pick<Db, "selectDistinct" | "insert">, key: string) {
    const owners = await tx.selectDistinct({ id: gameAccounts.ownerId }).from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
        .where(and(eq(pluginSettings.enabled, true), inArray(pluginSettings.pluginKey, [key, ...RUNS_INSIDE[key] ?? []])))
    await publishMany(tx, owners.map(({ id }) => ({ channel: userChannel(id), data: { v: 1, kind: "alerts" } satisfies UserEvent })))
}

export async function blockPlugin(db: Db, actorId: string, { key, reason }: typeof BlockPlugin._output) {
    await db.transaction(async tx => {
        const [entry] = await tx.select({ force: pluginCatalog.force, hidden: pluginCatalog.hidden }).from(pluginCatalog).where(eq(pluginCatalog.key, key))
        if (!entry || entry.force || entry.hidden)
            throw fail("BAD_REQUEST", "PLUGIN_NOT_BLOCKABLE")
        await tx.insert(pluginBlocks).values({ pluginKey: key, reason, createdBy: actorId }).onConflictDoUpdate({ target: pluginBlocks.pluginKey, set: { reason } })
        await audit(tx, { actorId, action: "admin.plugin.block", targetType: "plugin", targetId: key, meta: { reason } })
        await tellPlayers(tx, key)
    })
}

export async function unblockPlugin(db: Db, actorId: string, key: string) {
    await db.transaction(async tx => {
        const [removed] = await tx.delete(pluginBlocks).where(eq(pluginBlocks.pluginKey, key)).returning({ reason: pluginBlocks.reason })
        if (!removed)
            return
        await audit(tx, { actorId, action: "admin.plugin.unblock", targetType: "plugin", targetId: key, meta: removed })
        await tellPlayers(tx, key)
    })
}

/** The catalog as players see it, with the reason beside each plugin an admin turned off. */
export async function playerCatalog(db: Db): Promise<PluginCatalogEntry[]> {
    const [catalog, blocks] = await Promise.all([loadCatalog(db), db.select().from(pluginBlocks)])
    const blocked = blocksInForce(blocks)
    return catalog.filter(entry => !entry.hidden).map(entry => blocked.has(entry.key) ? { ...entry, blocked: blocked.get(entry.key) } : entry)
}

/** The blocked plugins this player has on for any account. */
export async function blockedPluginsOf(db: Reader, userId: string) {
    const blocked = blocksInForce(await db.select().from(pluginBlocks))
    if (!blocked.size)
        return []
    const on = await db.selectDistinct({ key: pluginSettings.pluginKey }).from(pluginSettings).innerJoin(gameAccounts, eq(gameAccounts.id, pluginSettings.accountId))
        .where(and(eq(gameAccounts.ownerId, userId), eq(pluginSettings.enabled, true), inArray(pluginSettings.pluginKey, [...blocked.keys()]))).orderBy(asc(pluginSettings.pluginKey))
    return on.map(({ key }) => ({ key, reason: blocked.get(key)!.reason }))
}
```

- [ ] **Wire it in**

```diff
+++ b/apps/api/src/errors.ts
@@ -90,4 +90,5 @@ export const ERRORS = {
     STORE_SLOW: [],
     STORE_REQUEST_REUSED: [],
+    PLUGIN_NOT_BLOCKABLE: [],
     PLUGIN_UNKNOWN: ["plugin"],
     PLUGIN_OPTION_UNKNOWN: ["plugin", "option"],
+++ b/apps/api/src/routers/admin.ts
@@ -19,4 +19,5 @@ import { accountRuns, listAccounts, loadGameItems, setDesiredState, stopUnentitl
 import { contains } from "../services/search.ts"
 import { getBan, listBans, setBanNote } from "../services/bans.ts"
+import { blockPlugin, listPlugins, unblockPlugin } from "../services/plugin-blocks.ts"
 import { problemAccounts, problemsOverview } from "../services/problems.ts"
 import { createProxy, listProxies, proxiesOfAccounts, removeProxy, setAccountProxy, updateProxy } from "../services/proxies.ts"
@@ -283,4 +284,9 @@ export const adminRouter = os.router({
         }),
     },
+    plugins: {
+        list: os.plugins.list.use(admin).handler(({ context: { db } }) => listPlugins(db)),
+        block: os.plugins.block.use(admin).handler(({ context: { db, user }, input }) => blockPlugin(db, user.id, input)),
+        unblock: os.plugins.unblock.use(admin).handler(({ context: { db, user }, input }) => unblockPlugin(db, user.id, input.key)),
+    },
     servers: {
         list: os.servers.list.use(admin).handler(({ context: { db } }) =>
+++ b/apps/api/src/routers/client.ts
@@ -5,4 +5,5 @@ import { clientContract } from "@gge/contracts"
 import type { Ctx } from "../context.ts"
 import { alertsFor, dismissAlert } from "../services/alerts.ts"
+import { playerCatalog } from "../services/plugin-blocks.ts"
 import { audit } from "../services/audit.ts"
 import { requireBillingLive } from "../services/billing.ts"
@@ -13,5 +14,5 @@ import { myPurchases } from "../services/purchases.ts"
 import { pointsSummary, redeemPoints } from "../services/points.ts"
 import {
-    accountProblems, accountRuns, createAccount, getOwnedAccount, listOwnedAccounts, attackLimitFor, loadCatalog, loadGameItems, ownedBy, removeAccounts, setDesiredState, startAccounts, updateAccount,
+    accountProblems, accountRuns, createAccount, getOwnedAccount, listOwnedAccounts, attackLimitFor, loadGameItems, ownedBy, removeAccounts, setDesiredState, startAccounts, updateAccount,
 } from "../services/accounts.ts"
 import { confirmChannelCode, requestChannelCode, verifiedDiscordChannels } from "../services/discord-channels.ts"
@@ -180,6 +181,5 @@ export const clientRouter = os.router({
     },
     plugins: {
-        catalog: os.plugins.catalog.use(verified).handler(async ({ context }) =>
-            (await loadCatalog(context.db)).filter(entry => !entry.hidden)),
+        catalog: os.plugins.catalog.use(verified).handler(({ context }) => playerCatalog(context.db)),
         attackLimit: os.plugins.attackLimit.use(verified).handler(({ context }) => attackLimitFor(context.db, context.user.id)),
     },
+++ b/apps/api/src/services/alerts.ts
@@ -7,8 +7,9 @@ import { announcementDismissals, announcements, isBillingLive, loadPlanOwners, p
 import { ownerAccounts } from "./accounts.ts"
 import { audit } from "./audit.ts"
+import { blockedPluginsOf } from "./plugin-blocks.ts"
 import { billingSettings, pointsBalance } from "./points.ts"
 import { fail } from "../errors.ts"
 
-type Reader = Pick<Db, "select">
+type Reader = Pick<Db, "select" | "selectDistinct">
 
 const DAY_MS = 24 * 60 * 60 * 1000
@@ -45,9 +46,10 @@ async function pointsNudge(db: Reader, userId: string, dismissedAt: Date | null)
 
 export async function alertsFor(db: Reader, userId: string, now = new Date()): Promise<Alerts> {
-    const [[row], accounts, billingLive, live] = await Promise.all([
+    const [[row], accounts, billingLive, live, blockedPlugins] = await Promise.all([
         db.select({ ...planOwnerColumns, pointsNudgeDismissedAt: users.pointsNudgeDismissedAt }).from(users).where(eq(users.id, userId)),
         ownerAccounts(db, userId),
         isBillingLive(db),
         liveAnnouncements(db, userId, now),
+        blockedPluginsOf(db, userId),
     ])
     const owner = (await loadPlanOwners(db, [row!], now)).get(userId)!
@@ -55,5 +57,5 @@ export async function alertsFor(db: Reader, userId: string, now = new Date()): P
     const overLimit = owner.role !== "admin" && !owner.noPlan && counted > owner.maxBots ? { limit: owner.maxBots, counted } : null
     if (!billingLive || owner.role === "admin")
-        return { plan: null, noPlan: false, overLimit, points: null, announcements: live }
+        return { plan: null, noPlan: false, overLimit, points: null, blockedPlugins, announcements: live }
 
     // Periods queue without gaps, so the latest one ends the player's cover, whether that is still to come or has passed.
@@ -65,5 +67,5 @@ export async function alertsFor(db: Reader, userId: string, now = new Date()): P
     const daysLeft = last && !owner.noPlan ? Math.ceil((last.endsAt.getTime() - now.getTime()) / DAY_MS) : 0
     const plan = last && daysLeft <= PLAN_BANNER_DAYS ? { planId: last.planId, isTrial: last.source === "trial", endsAt: last.endsAt, daysLeft } : null
-    return { plan, noPlan: owner.noPlan, overLimit, points, announcements: live }
+    return { plan, noPlan: owner.noPlan, overLimit, points, blockedPlugins, announcements: live }
 }
 
+++ b/apps/docs/src/data/internal-codes.ts
@@ -8,5 +8,5 @@ export const ADMIN_ONLY_CODES = [
     "CANNOT_DISABLE_SELF", "CANNOT_CHANGE_OWN_ROLE", "CANNOT_RESET_OWN_TWO_FACTOR",
     "USER_NOT_FOUND",
-    "BAN_NOT_FOUND", "PROXY_NOT_FOUND", "PROXY_OFF", "PROXY_TWIN_PIN",
+    "BAN_NOT_FOUND", "PLUGIN_NOT_BLOCKABLE", "PROXY_NOT_FOUND", "PROXY_OFF", "PROXY_TWIN_PIN",
     "PLAN_NOT_FOUND", "PACKAGE_NOT_FOUND", "PURCHASE_NOT_FOUND", "PURCHASE_NOT_PAID", "PRICE_NEEDS_CURRENCY", "PAYSTACK_NOT_CONFIGURED",
     "CODE_NOT_FOUND", "CANCEL_CODE_USED",
+++ b/packages/i18n/catalogs/en/errors.json
@@ -78,4 +78,5 @@
   "STORE_SLOW": "The bot didn't answer in time. Try again in a moment.",
   "STORE_REQUEST_REUSED": "This purchase was already sent with different details. Start it again.",
+  "PLUGIN_NOT_BLOCKABLE": "This plugin can't be turned off, because every bot or other plugins need it.",
   "PLUGIN_UNKNOWN": "unknown plugin {{plugin}}",
   "PLUGIN_OPTION_UNKNOWN": "unknown option {{plugin}}.{{option}}",
```

- [ ] **Add the new field to the old alert test**

```diff
+++ b/apps/api/test/alerts.test.ts
@@ -48,5 +48,5 @@ describe("while billing is off", () => {
         await period(p.id, 2 * DAY, "trial")
         await admin.api.billing.adjustPoints({ userId: p.id, delta: 20, note: "test grant" })
-        expect(await p.api.alerts.list()).toEqual({ plan: null, noPlan: false, overLimit: null, points: null, announcements: [] })
+        expect(await p.api.alerts.list()).toEqual({ plan: null, noPlan: false, overLimit: null, points: null, blockedPlugins: [], announcements: [] })
     })
 
```

- [ ] **Run:** `cd apps/api && npx vitest run test/plugin-blocks.test.ts test/alerts.test.ts test/errors.test.ts`. Expected: all pass. The errors test needs the new code's English text. The docs build (Task 9) needs it in `internal-codes.ts`.

Never `git add apps/runner` as a whole: a checkout may hold probe scripts.

- [ ] **Commit**

```bash
git add apps/api apps/docs apps/runner/src apps/runner/test packages
git commit -m "feat: turn a plugin off for every account, with a reason players see" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

### Task 5: What the player sees

- [ ] **Add the banner's test and field**

```diff
+++ b/apps/client/test/alert-banners.test.ts
@@ -6,5 +6,5 @@ const now = new Date("2026-11-17T12:00:00Z")
 const HOUR = 60 * 60 * 1000
 const DAY = 24 * HOUR
-const none: Alerts = { plan: null, noPlan: false, overLimit: null, points: null, announcements: [] }
+const none: Alerts = { plan: null, noPlan: false, overLimit: null, points: null, blockedPlugins: [], announcements: [] }
 const announcement = (id: string, severity: "info" | "warning" | "critical") =>
     ({ id, severity, title: id, body: "", linkUrl: null, dismissible: true, startsAt: now })
@@ -27,4 +27,13 @@ test("the last day counts down in hours, never zero", () => {
 
 describe("which banners show", () => {
+    test("each plugin an admin turned off shows with its reason, inside an account too", () => {
+        const alerts: Alerts = { ...none, blockedPlugins: [{ key: "feast", reason: "Being fixed" }, { key: "tax", reason: "Later" }] }
+        for (const scope of ["accounts", "account"] as const)
+            expect(bannerModels(alerts, [], now, scope)).toEqual([
+                { id: "blocked-feast", severity: "warning", kind: "blockedPlugin", plugin: "feast", reason: "Being fixed" },
+                { id: "blocked-tax", severity: "warning", kind: "blockedPlugin", plugin: "tax", reason: "Later" },
+            ])
+    })
+
     test("nothing to say, nothing shown", () => {
         expect(bannerModels(none, [], now)).toEqual([])
@@ -56,5 +65,5 @@ describe("which banners show", () => {
             noPlan: false,
             overLimit: { limit: 1, counted: 2 },
-            points: { balance: 9, cost: 8, days: 28, planId: "basic" },
+            points: { balance: 9, cost: 8, days: 28, planId: "basic" }, blockedPlugins: [],
             announcements: [announcement("down", "critical"), announcement("news", "info")],
         }
```

- [ ] **Add the banner, the notice and the refetch.** The switch and the settings stay usable: they apply once the plugin is back.

```diff
+++ b/apps/client/src/alert-banners.ts
@@ -17,4 +17,5 @@ export type BannerModel = { id: string; severity: AlertSeverity } & (
     | { kind: "overLimit"; stopped: number; limit: number }
     | { kind: "attention"; accounts: { id: string; name: string }[] }
+    | { kind: "blockedPlugin"; plugin: string; reason: string }
     | { kind: "points"; balance: number; days: number; planId: PlanId }
     | { kind: "announcement"; announcement: PlayerAnnouncement }
@@ -65,4 +66,6 @@ export function bannerModels(alerts: Alerts | undefined, attention: { id: string
     if (attention.length && scope === "accounts")
         banners.push({ id: "attention", severity: "warning", kind: "attention", accounts: attention })
+    for (const { key, reason } of alerts?.blockedPlugins ?? [])
+        banners.push({ id: `blocked-${key}`, severity: "warning", kind: "blockedPlugin", plugin: key, reason })
     for (const announcement of alerts?.announcements ?? [])
         banners.push({ id: announcement.id, severity: announcement.severity, kind: "announcement", announcement })
+++ b/apps/client/src/components/AlertBanners.tsx
@@ -21,4 +21,5 @@ export function AlertBanners({ scope }: { scope: BannerScope }) {
     const { t, i18n } = useTranslation("client")
     const { t: tc } = useTranslation("common")
+    const { t: tb } = useTranslation("bot")
     const navigate = useNavigate()
     const { pathname, search } = useLocation()
@@ -89,4 +90,6 @@ export function AlertBanners({ scope }: { scope: BannerScope }) {
                     : { ...base, message: <Trans t={t} i18nKey="alerts.attention" count={model.accounts.length} components={bold} />, actions: go(t("alerts.action.showAccounts"), "/") }
             }
+            case "blockedPlugin":
+                return { ...base, title: t("alerts.blockedPlugin", { plugin: tb(model.plugin, { defaultValue: model.plugin }) }), message: model.reason, actions: [] }
             case "points":
                 return {
+++ b/apps/client/src/pages/Module.tsx
@@ -1,4 +1,4 @@
 import { useMutation, useQuery } from "@tanstack/react-query"
-import { App, Card, Progress, Skeleton, Tabs, Tag, Typography, type FormInstance } from "antd"
+import { Alert, App, Card, Progress, Skeleton, Tabs, Tag, Typography, type FormInstance } from "antd"
 import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react"
 import { useTranslation } from "react-i18next"
@@ -82,5 +82,7 @@ function ModuleBody({ module, entries, catalog, account, attackLimit }: {
             dispatch({ type: "saved" })
             setMixed(false)
-            void queryClient.invalidateQueries({ queryKey: orpc.accounts.list.key() })
+            // The banner about blocked plugins follows which ones are on.
+            for (const queryKey of [orpc.accounts.list.key(), orpc.alerts.key()])
+                void queryClient.invalidateQueries({ queryKey })
             message.success(t("module.saved", { name: account.name }))
         },
@@ -153,4 +155,9 @@ function ModuleBody({ module, entries, catalog, account, attackLimit }: {
             <PanelHeader module={module} enable={enable || undefined} />
             <div className="gge-panel-body">
+                {entries.map(entry => entry.blocked && (
+                    <Alert key={entry.key} type="warning" showIcon style={{ marginBottom: 16 }}
+                        title={entries.length > 1 ? t("alerts.blockedPlugin", { plugin: tb(entry.key, { defaultValue: entry.key }) }) : t("plugins.blocked")}
+                        description={<>{entry.blocked.reason}<br />{t("plugins.blockedBody")}</>} />
+                ))}
                 {showStatus && (
                     <ParchmentCard title={t("module.status")}>
+++ b/apps/client/src/realtime.ts
@@ -130,6 +130,6 @@ export function useRealtime(userId: string | undefined, onNotification: (notific
             }
             if (event.kind === "alerts") {
-                // An admin changed the plan or limit: the banners, the plan page and which accounts may run all follow from it.
-                for (const queryKey of [orpc.alerts.key(), orpc.billing.key(), listKey, orpc.auth.me.queryKey()])
+                // An admin changed the plan or limit, or turned a plugin off: the banners, the plan page, the modules and which accounts may run follow from it.
+                for (const queryKey of [orpc.alerts.key(), orpc.billing.key(), listKey, orpc.auth.me.queryKey(), orpc.plugins.catalog.queryKey()])
                     void queryClient.invalidateQueries({ queryKey })
                 return
+++ b/packages/i18n/catalogs/en/client.json
@@ -1519,4 +1519,7 @@
   "rift.ladder.current": "This level",
   "rift.ladder.notYet": "Not yet",
-  "rift.ladder.yes": "Yes"
+  "rift.ladder.yes": "Yes",
+  "alerts.blockedPlugin": "{{plugin}} is turned off by GGE Command",
+  "plugins.blocked": "Turned off by GGE Command",
+  "plugins.blockedBody": "Your settings are kept, and it runs again once it is turned back on."
 }
```

- [ ] **Run:** `cd apps/client && npx vitest run test/alert-banners.test.ts test/module-panel.test.tsx`, then `pnpm --filter @gge/client typecheck`. Expected: pass, no errors.

- [ ] **Commit**

```bash
git add apps/client packages/i18n
git commit -m "feat(client): say when a plugin is turned off for everyone, and why" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

### Task 6: The admin's Control page

- [ ] **Move the runner warning out of Overview**, so Control shows it too. A block does nothing while the runner is down. `apps/admin/src/components/RunnerWarning.tsx`:

```tsx
import { useQuery } from "@tanstack/react-query"
import { Alert } from "antd"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { orpc } from "../api.ts"

export const STALE_AFTER_S = 60

export const overviewQuery = () => ({ ...orpc.overview.queryOptions(), refetchInterval: 10_000 })

/** Seconds since the runner last reported, counting up between refetches; null when it never did. */
export function useRunnerAge(beatAt: Date | undefined) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    return beatAt ? Math.max(0, Math.round((now - beatAt.getTime()) / 1000)) : null
}

/** Shows once the runner stops reporting: until it is back, nothing an admin changes reaches a bot. */
export function RunnerWarning() {
    const { t } = useTranslation("admin")
    const overview = useQuery(overviewQuery())
    const age = useRunnerAge(overview.data?.runner?.beatAt)
    if (!overview.data || (age !== null && age <= STALE_AFTER_S))
        return null
    return <Alert type="warning" showIcon role="alert" style={{ marginBottom: 16 }} title={t("overview.stale")}
        description={age === null ? t("overview.noBeat") : t("overview.lastBeat", { count: age })} />
}
```

```diff
+++ b/apps/admin/src/pages/Overview.tsx
@@ -1,34 +1,22 @@
 import { LineChartOutlined } from "@ant-design/icons"
 import { useQuery } from "@tanstack/react-query"
-import { Alert, Button, Col, Row, Skeleton, Statistic } from "antd"
+import { Button, Col, Row, Skeleton, Statistic } from "antd"
 import dayjs from "dayjs"
-import { useEffect, useState } from "react"
 import { useTranslation } from "react-i18next"
 import { ParchmentCard, SigilStatus, type BotState, palette } from "@gge/ui"
-import { orpc } from "../api.ts"
 import { AdminPage, QueryError } from "../components/AdminPage.tsx"
+import { overviewQuery, RunnerWarning, STALE_AFTER_S, useRunnerAge } from "../components/RunnerWarning.tsx"
 
 const STATES: BotState[] = ["running", "starting", "error", "crash_loop", "banned", "auth_failed", "stopped"]
-const STALE_AFTER_S = 60
 const GRAFANA_URL = import.meta.env.VITE_GRAFANA_URL as string | undefined
 
-function useNow() {
-    const [now, setNow] = useState(() => Date.now())
-    useEffect(() => {
-        const timer = setInterval(() => setNow(Date.now()), 1000)
-        return () => clearInterval(timer)
-    }, [])
-    return now
-}
-
 export function Overview() {
     const { t } = useTranslation("admin")
     const { t: tc } = useTranslation("common")
-    const overview = useQuery({ ...orpc.overview.queryOptions(), refetchInterval: 10_000 })
-    const now = useNow()
+    const overview = useQuery(overviewQuery())
     const data = overview.data
     const runner = data?.runner
-    const age = runner ? Math.max(0, Math.round((now - runner.beatAt.getTime()) / 1000)) : null
-    const stale = !runner || (age ?? 0) > STALE_AFTER_S
+    const age = useRunnerAge(runner?.beatAt)
+    const stale = age === null || age > STALE_AFTER_S
 
     return (
@@ -37,8 +25,5 @@ export function Overview() {
         )}>
             {overview.error && <QueryError error={overview.error} onRetry={() => void overview.refetch()} />}
-            {data && stale && (
-                <Alert type="warning" showIcon role="alert" style={{ marginBottom: 16 }} title={t("overview.stale")}
-                    description={runner ? t("overview.lastBeat", { count: age ?? 0 }) : t("overview.noBeat")} />
-            )}
+            <RunnerWarning />
             {overview.isPending ? <ParchmentCard><Skeleton active /></ParchmentCard> : data && (
                 <Row gutter={[16, 16]}>
```

- [ ] **Write the buttons and the bar.** `apps/admin/src/components/PluginBlock.tsx`:

```tsx
import { useMutation, useQuery } from "@tanstack/react-query"
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router"
import type { AdminPlugin } from "@gge/contracts"
import { messageOf } from "@gge/ui"
import { orpc, queryClient } from "../api.ts"
import { useMe } from "../auth.tsx"

/** Another admin may turn a plugin off at any time, and the counts move as bots start and stop. */
export const pluginsQuery = () => ({ ...orpc.plugins.list.queryOptions(), refetchInterval: 30_000 })
const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.plugins.key() })

/** The plugin's name as players see it, or its key once it left the catalog. */
export function usePluginName() {
    const { t } = useTranslation("bot")
    return (key: string) => t(key, { defaultValue: key })
}

/** What the change does to bots that run now. */
function useRestartNote() {
    const { t } = useTranslation("admin")
    return (running: number) => running ? t("control.restarts", { n: running }) : t("control.noRestarts")
}

/** Turns a plugin off for every account, or changes the reason of one that is off. */
export function BlockPluginButton({ plugin, small }: { plugin: AdminPlugin; small?: boolean }) {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const { t: tc } = useTranslation("common")
    const nameOf = usePluginName()
    const restartNote = useRestartNote()
    const [open, setOpen] = useState(false)
    const [form] = Form.useForm<{ reason: string }>()
    const off = plugin.block !== null
    const block = useMutation(orpc.plugins.block.mutationOptions({
        onSuccess: () => { message.success(off ? t("control.reasonSaved") : t("control.turnedOff", { plugin: nameOf(plugin.key) })); setOpen(false) },
        onError: error => message.error(messageOf(error)),
        onSettled: refresh,
    }))
    return (
        <>
            <Button danger={!off} size={small ? "small" : "middle"} onClick={() => setOpen(true)}
                aria-label={t(off ? "control.changeReasonOf" : "control.turnOffOf", { plugin: nameOf(plugin.key) })}>
                {t(off ? "control.changeReason" : "control.turnOff")}
            </Button>
            <Modal open={open} onCancel={() => setOpen(false)} destroyOnHidden confirmLoading={block.isPending} onOk={() => form.submit()}
                title={t(off ? "control.changeReasonOf" : "control.turnOffOf", { plugin: nameOf(plugin.key) })}
                okText={off ? tc("action.save") : t("control.turnOff")} okButtonProps={{ danger: !off }}>
                {!off && (
                    <>
                        <Typography.Paragraph>{t("control.offBody", { n: plugin.enabled })}</Typography.Paragraph>
                        {plugin.alsoStops.map(key => <Typography.Paragraph key={key}>{t("control.alsoStops", { plugin: nameOf(plugin.key), other: nameOf(key) })}</Typography.Paragraph>)}
                        <Typography.Paragraph>{restartNote(plugin.running)}</Typography.Paragraph>
                    </>
                )}
                <Form form={form} layout="vertical" requiredMark={false} preserve={false} disabled={block.isPending} initialValues={{ reason: plugin.block?.reason ?? "" }}
                    onFinish={({ reason }) => block.mutate({ key: plugin.key, reason })}>
                    <Form.Item name="reason" label={t("control.reason")} extra={t("control.reasonHint")} rules={[{ required: true, whitespace: true, message: t("control.reasonRequired") }]}>
                        <Input.TextArea autoFocus maxLength={300} showCount rows={3} />
                    </Form.Item>
                </Form>
            </Modal>
        </>
    )
}

export function UnblockPluginButton({ plugin }: { plugin: AdminPlugin }) {
    const { message } = App.useApp()
    const { t } = useTranslation("admin")
    const nameOf = usePluginName()
    const restartNote = useRestartNote()
    const unblock = useMutation(orpc.plugins.unblock.mutationOptions({
        onSuccess: () => message.success(t("control.turnedOn", { plugin: nameOf(plugin.key) })),
        onError: error => message.error(messageOf(error)),
        onSettled: refresh,
    }))
    const label = t(plugin.inCatalog ? "control.turnOn" : "control.remove")
    return (
        <Popconfirm title={t(plugin.inCatalog ? "control.turnOnOf" : "control.removeOf", { plugin: nameOf(plugin.key) })} okText={label}
            description={plugin.inCatalog ? restartNote(plugin.running) : undefined} onConfirm={() => unblock.mutateAsync({ key: plugin.key }).catch(() => {})}>
            <Button type={plugin.inCatalog ? "primary" : "default"} loading={unblock.isPending}>{label}</Button>
        </Popconfirm>
    )
}

/** On every admin page while a plugin is off, so nobody forgets to turn it on again. */
export function ActiveBlocks() {
    const { t, i18n } = useTranslation("admin")
    const nameOf = usePluginName()
    const signedIn = !!useMe().data
    const plugins = useQuery({ ...pluginsQuery(), enabled: signedIn })
    const off = plugins.data?.filter(plugin => plugin.block) ?? []
    if (!off.length)
        return null
    const names = new Intl.ListFormat(i18n.language).format(off.map(plugin => nameOf(plugin.key)))
    return <Alert type="error" showIcon style={{ marginBottom: 16 }} title={t("control.active", { plugins: names })} action={<Link to="/control">{t("nav.control")}</Link>} />
}
```

- [ ] **Write the page.** `apps/admin/src/pages/Control.tsx`:

```tsx
import { useQuery } from "@tanstack/react-query"
import { Flex, Input, Table, Tag, Typography } from "antd"
import dayjs from "dayjs"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { AdminPlugin } from "@gge/contracts"
import { ParchmentCard } from "@gge/ui"
import { AdminPage, QueryError } from "../components/AdminPage.tsx"
import { BlockPluginButton, pluginsQuery, UnblockPluginButton, usePluginName } from "../components/PluginBlock.tsx"
import { RunnerWarning } from "../components/RunnerWarning.tsx"

/** Switches that act on every account at once. */
export function Control() {
    const { t } = useTranslation("admin")
    const nameOf = usePluginName()
    const plugins = useQuery(pluginsQuery())
    const [search, setSearch] = useState("")
    const wanted = search.trim().toLowerCase()
    // Plugins every bot or other plugins need can't be turned off, so they aren't offered.
    const rows = plugins.data?.filter(p => (p.blockable || p.block) && (!wanted || `${p.key} ${nameOf(p.key)}`.toLowerCase().includes(wanted)))
        .toSorted((a, b) => Number(!!b.block) - Number(!!a.block) || b.enabled - a.enabled || nameOf(a.key).localeCompare(nameOf(b.key)))

    return (
        <AdminPage title={t("nav.control")}>
            <RunnerWarning />
            {plugins.error && <QueryError error={plugins.error} onRetry={() => void plugins.refetch()} />}
            <ParchmentCard title={t("control.plugins")} extra={
                <Input.Search allowClear placeholder={t("control.search")} aria-label={t("control.search")} style={{ width: 220 }} value={search} onChange={e => setSearch(e.target.value)} />
            }>
                <Typography.Paragraph type="secondary">{t("control.intro")}</Typography.Paragraph>
                <Table<AdminPlugin> rowKey="key" loading={plugins.isPending} dataSource={rows} pagination={false} scroll={{ x: 900 }}
                    columns={[
                        {
                            title: t("problems.plugin"), key: "plugin",
                            render: (_, p) => <><Typography.Text strong>{nameOf(p.key)}</Typography.Text><br /><Typography.Text type="secondary" code>{p.key}</Typography.Text></>,
                        },
                        { title: t("control.enabled"), dataIndex: "enabled", align: "right" },
                        { title: t("control.running"), dataIndex: "running", align: "right" },
                        {
                            title: t("control.state"), key: "state",
                            render: (_, p) => p.block && (
                                <>
                                    <Tag color="red">{t("control.off")}</Tag>{!p.inCatalog && <Tag>{t("control.gone")}</Tag>}
                                    <div>{p.block.reason}</div>
                                    <Typography.Text type="secondary">{[dayjs(p.block.since).format("D MMM YYYY HH:mm"), p.block.by].filter(Boolean).join(" · ")}</Typography.Text>
                                </>
                            ),
                        },
                        {
                            title: "", key: "actions", align: "right",
                            render: (_, p) => <Flex gap={8} justify="end">{p.blockable && <BlockPluginButton plugin={p} />}{p.block && <UnblockPluginButton plugin={p} />}</Flex>,
                        },
                    ]} />
            </ParchmentCard>
        </AdminPage>
    )
}
```

- [ ] **Add the route, the navigation, the bar and the Problems button.** A row whose `plugin` isn't a plugin an admin can block, such as a core script, gets no button.

```diff
+++ b/apps/admin/src/components/AdminPage.tsx
@@ -1,3 +1,3 @@
-import { AuditOutlined, CloudServerOutlined, CreditCardOutlined, DashboardOutlined, NotificationOutlined, SettingOutlined, StopOutlined, TeamOutlined, UserOutlined, WarningOutlined } from "@ant-design/icons"
+import { AuditOutlined, CloudServerOutlined, ControlOutlined, CreditCardOutlined, DashboardOutlined, NotificationOutlined, SettingOutlined, StopOutlined, TeamOutlined, UserOutlined, WarningOutlined } from "@ant-design/icons"
 import { Alert, Button } from "antd"
 import type { ReactNode } from "react"
@@ -6,4 +6,5 @@ import { useLocation, useNavigate } from "react-router"
 import { CampaignLayout, ErrorBoundary, messageOf, type NavItem } from "@gge/ui"
 import { useLogout, useMe } from "../auth.tsx"
+import { ActiveBlocks } from "./PluginBlock.tsx"
 
 const NAV = [
@@ -13,4 +14,5 @@ const NAV = [
     { key: "problems", path: "/problems", label: { key: "nav.problems", ns: "admin" }, icon: <WarningOutlined /> },
     { key: "bans", path: "/bans", label: { key: "nav.bans", ns: "admin" }, icon: <StopOutlined /> },
+    { key: "control", path: "/control", label: { key: "nav.control", ns: "admin" }, icon: <ControlOutlined /> },
     { key: "proxies", path: "/proxies", label: { key: "nav.proxies", ns: "admin" }, icon: <CloudServerOutlined /> },
     { key: "billing", path: "/billing", label: { key: "nav.billing", ns: "admin" }, icon: <CreditCardOutlined /> },
@@ -37,5 +39,5 @@ export function AdminPage({ title, extra, children }: { title: string; extra?: R
             username={me.data?.username ?? ""}
             onLogout={async () => { await logout.mutateAsync({}); navigate("/login", { replace: true }) }}>
-            <ErrorBoundary resetKey={locationKey}>{children}</ErrorBoundary>
+            <ErrorBoundary resetKey={locationKey}><ActiveBlocks />{children}</ErrorBoundary>
         </CampaignLayout>
     )
+++ b/apps/admin/src/main.tsx
@@ -15,4 +15,5 @@ import { BanDetail } from "./pages/BanDetail.tsx"
 import { Bans } from "./pages/Bans.tsx"
 import { Billing } from "./pages/Billing.tsx"
+import { Control } from "./pages/Control.tsx"
 import { Login } from "./pages/Login.tsx"
 import { Overview } from "./pages/Overview.tsx"
@@ -46,4 +47,5 @@ createRoot(document.getElementById("root")!, {
                             <Route path="/bans" element={guarded(<Bans />)} />
                             <Route path="/bans/:id" element={guarded(<BanDetail />)} />
+                            <Route path="/control" element={guarded(<Control />)} />
                             <Route path="/proxies" element={guarded(<Proxies />)} />
                             <Route path="/billing" element={guarded(<Billing />)} />
+++ b/apps/admin/src/pages/Problems.tsx
@@ -9,4 +9,5 @@ import { client, orpc } from "../api.ts"
 import { AdminPage, QueryError } from "../components/AdminPage.tsx"
 import { duration } from "../components/ban-text.tsx"
+import { BlockPluginButton, pluginsQuery } from "../components/PluginBlock.tsx"
 import { PLUGIN, SERVER, useListParams } from "../components/useListParams.ts"
 
@@ -48,4 +49,6 @@ export function Problems() {
     const problems = useQuery(orpc.problems.list.queryOptions({ input: { range, plugin, serverId }, placeholderData: keepPreviousData, refetchInterval: REFRESH_MS }))
     const servers = useQuery(orpc.servers.list.queryOptions({ staleTime: Infinity }))
+    const pluginList = useQuery(pluginsQuery())
+    const blockable = new Map(pluginList.data?.filter(p => p.blockable).map(p => [p.key, p]))
     const data = problems.data
     const perHour = (count: number, hours: number) => t("problems.perHour", { rate: count / hours })
@@ -88,4 +91,13 @@ export function Problems() {
                             },
                             { title: t("problems.lastSeen"), dataIndex: "lastHour", render: hourText },
+                            {
+                                title: "", key: "actions", align: "right",
+                                render: (_, g) => {
+                                    const entry = blockable.get(g.plugin)
+                                    if (!entry)
+                                        return null
+                                    return entry.block ? <Tag color="red">{t("control.off")}</Tag> : <BlockPluginButton small plugin={entry} />
+                                },
+                            },
                         ]} />
                 )}
+++ b/packages/i18n/catalogs/en/admin.json
@@ -487,4 +487,32 @@
   "bans.noOptions": "No options",
   "bans.total": "Bans: {{n, number}}",
-  "bans.share": "{{share, number(style: percent; maximumFractionDigits: 0)}} ({{n, number}})"
+  "bans.share": "{{share, number(style: percent; maximumFractionDigits: 0)}} ({{n, number}})",
+  "nav.control": "Control",
+  "control.plugins": "Plugins",
+  "control.search": "Find a plugin",
+  "control.intro": "Turning a plugin off stops it for every account until you turn it on again. Each player's own settings are kept.",
+  "control.enabled": "Accounts with it on",
+  "control.running": "Bots that restart",
+  "control.state": "State",
+  "control.off": "Turned off",
+  "control.gone": "No longer in this version",
+  "control.turnOff": "Turn off plugin",
+  "control.turnOffOf": "Turn off {{plugin}} for everyone",
+  "control.turnOn": "Turn on again",
+  "control.turnOnOf": "Turn on {{plugin}} for everyone?",
+  "control.remove": "Remove",
+  "control.removeOf": "Remove {{plugin}} from the list?",
+  "control.changeReason": "Change reason",
+  "control.changeReasonOf": "Change the reason for {{plugin}}",
+  "control.offBody": "Accounts with it on: {{n, number}}. Their players see that it is turned off, and the reason you give.",
+  "control.alsoStops": "This also stops {{other}}, because it uses {{plugin}} to make parts.",
+  "control.restarts": "Bots that log out and in again: up to {{n, number}}, about 2 seconds apart. One waiting for its player keeps waiting.",
+  "control.noRestarts": "No bot restarts.",
+  "control.reason": "Reason",
+  "control.reasonHint": "Players see this text as you write it.",
+  "control.reasonRequired": "Enter a reason.",
+  "control.turnedOff": "{{plugin}} is turned off",
+  "control.turnedOn": "{{plugin}} is on again",
+  "control.reasonSaved": "Reason saved",
+  "control.active": "Turned off for everyone: {{plugins}}"
 }
```

- [ ] **Run:** `pnpm --filter @gge/admin typecheck && pnpm lint`. Expected: no errors.

- [ ] **Commit**

```bash
git add apps/admin packages/i18n
git commit -m "feat(admin): a Control page that turns a plugin off for everyone" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

### Task 7: Translations

`packages/i18n/test/catalogs.test.ts` fails until this is done.

- [ ] Read `packages/i18n/GLOSSARY.md` and `REVIEW.md`.
- [ ] Add `nav.control` and every `control.*` key to `admin.json`, `alerts.blockedPlugin`, `plugins.blocked` and `plugins.blockedBody` to `client.json`, and `PLUGIN_NOT_BLOCKABLE` to `errors.json`, in the 27 other locales. Keep "GGE Command" as it is. The counts are worded so none needs plural forms.
- [ ] Run `pnpm --filter @gge/i18n test`. Expected: all pass.

- [ ] **Commit**

```bash
git add packages/i18n
git commit -m "feat(i18n): the plugin off switch in every language" -m "Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
```

### Task 8: See it in the real apps

- [ ] Add `driveControl` to `.claude/skills/verify/scripts/drive-admin.cjs` and `control: driveControl` to the `DRIVE_ONLY` map, beside `driveBans`. Reuse its sign-in and its `axe`, `noOverflowAt390` and `inOtherLanguages` helpers. In the seeded data, turn `refineryToolsmith` and `recruitTools` on for Ironhold through `dev-db.cjs`'s `storePluginSettings`, and put Ironhold's settings back at the end. Check:
  1. Control lists no `skips` or `stock`, and shows the runner warning, because the runner is off.
  2. **Turn off plugin** on Refinery names Recruit and tools, and says how many accounts have it on and how many bots restart. An empty reason is refused.
  3. After it, the row shows the tag and the reason, and the bar shows on Overview and Users.
  4. As `demo`, already open on the Recruit page: with Centrifugo running, the banner and the notice appear without a reload. Without Centrifugo, reload first. The switch and the options can still be changed and saved.
  5. **Change reason** reaches the player. **Turn on again** takes the bar, the banner and the notice away.
  6. A block row for a key that isn't in the catalog reads "No longer in this version" and can be removed.
  7. On Problems, an `attackKhan` row has the button and a `ggeBot` row has none. The button opens the same dialog.
  8. Axe is clean and nothing overflows at 1440 and 390, in English, German and Arabic, for Control and the dialog.
- [ ] Run `DRIVE_ONLY=control`, `DRIVE_ONLY=problems` and `DRIVE_ONLY=bans`, one after the other. Expected: every line `ok:`, no axe violations.
- [ ] Describe the step in `.claude/skills/verify/SKILL.md`.

### Task 9: Docs, review and full checks

- [ ] `docs/deployment/operations.md`: when a plugin gets accounts refused or banned, turn it off under Control. Say that every bot with it logs out and in again, about 2 seconds apart (50 bots take about 100 seconds), and that a bot waiting for its player keeps waiting.
- [ ] Run `pnpm build` in `apps/docs`. CI isn't running, and a new error code can break it.
- [ ] One independent review of the branch, then fix what it finds. Ask it to look hardest at `holds`: every way a start can happen, and every way a hold can stay too long.
- [ ] Run the runner, API, contracts, i18n, UI and client suites, then `pnpm typecheck` and `pnpm lint`. Expected: only the shop-list test fails.
- [ ] Push and open a pull request only when the user asks.
