# Admin A: incident control and the problems page

Status: draft for review. Build order: A, then [B](2026-12-25-admin-b-account-page-ban-review-design.md), then [C](2026-12-25-admin-c-support-tools-design.md).

## Goal

An admin can see that a plugin is causing trouble across accounts, and stop that plugin, one game server's bots or every bot, from the admin app. Today this takes a deploy, or `dc stop runner` on the server.

Done when:

- Turning a plugin off stops it on every running bot without a deploy, and turning it on again restores each player's own choice.
- Pausing the fleet or one server stops those bots, and resuming brings back the same ones.
- The problems page shows which refusals rose in the last hour, 24 hours or 7 days, and on how many accounts.
- An admin can stop, restart or move several accounts at once.

Not included: automatic switch-off when refusals rise, per-player plugin blocks, and charts that Grafana already has.

## 1. Plugin kill switch

**Data.** New table `plugin_blocks`: `plugin_key` text primary key, `reason` text (1 to 300 characters, shown to players), `created_by` (user, set null on delete), `created_at`. There is no foreign key to `plugin_catalog`, because the runner deletes and rewrites catalog rows at boot and a block must survive that. A statement trigger calls the existing `gge_notify_desired()`.

**Runner.** `loadSpecs` reads the blocks and leaves a blocked key out of the `plugins` it builds. Nothing is written to `plugin_settings`, so removing the block restores the player's setup. The attack plugin cap still counts a blocked plugin, so lifting a block can't push an account over its cap.

The supervisor's `reloads()` check already restarts a worker that loses or gains a plugin: the old worker is terminated at once, and the account logs in again through the start queue.

**Plugins that run inside others.** Recruit and tools calls Refinery and toolsmith's `craftFor` even while that plugin is off. Blocking `refineryToolsmith` therefore also leaves out `recruitTools`, from a small map of such pairs kept beside the block logic. The confirmation names both, and `blocked` and `blockedPlugins` cover a plugin stopped through such a pair, so its players see a reason too.

**Waits are kept.** Today a restart drops the supervisor's `retryTimer`, and with it two waits that protect a player: the one after they opened the game on another device, and the 30-minute one after an in-game problem. A block or a resume would drop them across the fleet and could throw people out of a game they are playing. The supervisor therefore keeps the end of these two waits per account, and `loginWait` honours it after a block, an unblock, a pause or an admin restart. A player's own Stop, Start or settings change clears it, as now.

To tell the two apart, `BotSpec` gains a `playerKey`: the credentials, server, event mode, and the plugins the player has enabled before blocks are applied. The wait is cleared when `playerKey` changes, or when the account is in none of `specs`, `paused` and `sleeping`. A proxy move and `restart_requested_at` aren't part of it, so they keep the wait.

**Cost.** Each block, and each removal, logs every affected bot out and in again, `START_GAP_MS` (2 s by default) apart and at least a minute after that account's last login. Fifty bots take about 100 seconds to return. The confirmation shows how many running bots will restart.

**API.** `plugins.list` returns each catalog entry's key, category, `force`, `hidden`, the number of accounts with it enabled, the number of those wanted running, and its block. `plugins.block({ key, reason })` and `plugins.unblock({ key })` are audited as `admin.plugin.block` and `admin.plugin.unblock`. Blocking again updates the reason. A `force` or `hidden` entry is refused with `PLUGIN_NOT_BLOCKABLE`, because other plugins load them.

**Player side.** `loadCatalog` adds an optional `blocked: { reason, since }` to the entry. The module's card shows "Turned off by GGE Command" with the reason. Its settings can still be edited and saved. `Alerts` gains `blockedPlugins`, the blocked plugins this player has enabled on any account, shown as a banner. Blocking and unblocking publish the existing `alerts` user event to those players, and the player app also refetches `plugins.catalog` on it.

## 2. Fleet pause

**Data.** New table `fleet_pauses`: `id`, `server_id` (null means every server), `reason` (shown to players), `created_by`, `created_at`, `resume_at` (null means until an admin resumes), `ended_at`. A partial unique index on `coalesce(server_id, 0)` where `ended_at is null` allows one open pause per scope. A statement trigger calls `gge_notify_desired()`.

A pause is active when `ended_at is null and (resume_at is null or resume_at > now())`. Creating a pause first closes an expired one in the same scope, in the same transaction.

**Runner.** `loadSpecs` puts accounts covered by an active pause in a new `paused` set on `Wanted` instead of `specs`, after the plan check and before the schedule check. `resume_at` joins the times that feed `nextChange`, so a timed pause ends on time.

`Supervisor.reconcile` treats `paused` as it treats `sleeping`: the failure streak stays, a stale error is cleared, and the run ends with a new end reason, `paused`. `stoppedBy("paused")` writes `stopped` and clears the error without ending the session.

`desired_state` never changes. A player who presses Start during a pause is wanted running, and starts on resume. A player who presses Stop stays stopped.

**API.** `fleet.pauses` lists active pauses with the number of accounts each holds. `fleet.pause({ serverId, reason, resumeAt })` and `fleet.resume({ id })` are audited as `admin.fleet.pause` and `admin.fleet.resume`. A second pause for a scope that has an active one is refused with `FLEET_ALREADY_PAUSED`.

**Overlap.** An account runs only when no active pause covers it. Resuming one server while the whole fleet is paused starts nothing, and the page says so.

**Player side.** `PublicAccount` gains `paused: { reason, resumeAt } | null`, set when the account is wanted and covered. The status badge shows "Paused by GGE Command", which wins over sleeping. `Alerts` gains `pauses` for the servers this player has accounts on. Pausing and resuming publish the `alerts` user event to the owners affected, which already makes the player app refetch its accounts. A timed pause ends without an API call, so the app also refetches when a status event arrives for an account it shows as paused. Plan time keeps running during a pause.

## 3. Bulk actions and restart

**Restart.** `game_accounts` gains `restart_requested_at`, which joins `restartKey` in `loadSpecs`. Writing it makes the supervisor restart the bot through its normal path, with the login gap kept. An account that isn't wanted running is skipped.

**API.** `accounts.bulk({ ids, action })` takes up to 200 ids and one action: `stop`, `restart`, or `setProxy` with a proxy id or null. The response gives `changed` and `skipped` ids. Unknown ids, accounts already in the state asked for, and event twins in a `setProxy` (a twin uses its main's proxy) are skipped. An unknown or disabled proxy refuses the whole call. Each changed account gets its own audit row (`account.force_stop`, `admin.account.restart`, `admin.account.set_proxy`), so audit filters by account keep working. The write and its audit rows are one transaction. Moving to a proxy may exceed that proxy's limit, as pinning does today.

**UI.** The Accounts table gets row selection for the current page and a bar with the three actions. Each asks for confirmation with the count. The selection clears when the filter or page changes.

## 4. Problems page

**Name the right plugin first.** A refusal is filed under the script that sent the request. Every attack is sent by the shared `attack.js`, and many other requests by `chores.js` or `protocols.js`, so most refusals name a shared script and not the plugin at fault. The 19 December `LORD_IS_USED` refusals would have shown only as `attack`.

The shared attack queue therefore runs each turn as the plugin that asked for it, through Node's `AsyncLocalStorage`. Every attack plugin already gives the queue its file name, including `assetMonitor.js` and `berimondKingdom.js`, so this covers the attack, its screen and its spies. A request outside the queue is named after the nearest plugin on the call stack, which covers `ask`. The queues in `protocols.js` remember the plugin that queued each task, so neither a wait nor another plugin's turn changes whose request it is. A request with no known plugin keeps the script name. This ships before the history starts, and also corrects the player's own Problems list. Old `bot_problems` rows keep their old names.

**Why a new table.** `bot_problems` holds one lifetime count per account and refusal, and keeps 100 rows per account. It can't say what rose in the last hour.

**Data.** New table `problem_hours`: `id`, `hour`, `account_id` (cascade), `plugin`, `command`, `error`, `count`, unique on `(account_id, plugin, command, error, hour)`, indexed on `hour`. The runner's `upsertProblems` adds each batch to it in the same transaction as `bot_problems`, with the hour taken from `last_at`. The hourly prune deletes rows older than 15 days, which covers a 7-day range, the 7 days before it and the current part-hour. There is no backfill, so the page says since when it has data.

**API.** `problems.list({ range, plugin?, serverId? })`, with `range` one of `1h`, `24h` and `7d`, groups by plugin, command and error. Each group has its count, its number of accounts, the count in the period just before, and when it was last seen. Counts are kept by whole hour, so each range is the current part-hour plus the last 1, 24 or 168 full hours. The period before is the same number of full hours just before that. Both are shown as refusals per hour, so a part-hour doesn't look like a fall. `problems.accounts({ range, plugin, command, error })` returns the affected accounts with owner, server and count, at most 200, most refusals first.

**UI.** A Problems page, sorted by accounts affected and then count, with filters for range, plugin and server in the URL. A group with no refusals in the period before is marked New. Expanding a group shows its accounts. Where `plugin` is a catalog key that can be blocked, the row has a **Turn off plugin** button, which opens the same confirmation as section 1. A refusal that still names a core script has no button.

## Admin navigation

Two new entries: **Problems**, and **Control**, which holds the plugin list and the pauses. While a pause or block is active, every admin page shows a bar naming it, so nobody forgets one.

## When things fail

| Case | Result |
|---|---|
| The runner is down when a block or pause is made | It is stored, and applies when the runner starts. The existing "runner stopped reporting" warning also shows on Control. |
| Reading blocks or pauses fails | The reconcile fails and is logged as today. Running bots carry on, and the next reconcile is within 30 s. |
| Two admins pause the same scope at once | The unique index refuses the second, returned as `FLEET_ALREADY_PAUSED`. |
| A blocked plugin leaves the catalog in a release | The block stays, is listed as "no longer in this version", and can be removed. |

## Tests

- **Runner specs:** a blocked plugin is left out and its settings are untouched; blocking `refineryToolsmith` also leaves out `recruitTools`; the cap still counts it; paused accounts are in `paused`; `resume_at` sets `nextChange`; plan checks still come first.
- **Attribution:** a request in a plugin's queue turn, also after a wait outside the queue, one sent through `ask`, and one that waited in a `protocols.js` queue behind another plugin's, name that plugin.
- **Supervisor:** a block, a resume and an admin restart keep the other-device and in-game waits, and a player's own change clears them; a pause ends the run with `paused`, keeps the streak and session, and resuming starts the account through the queue.
- **Store:** batches in one hour add up; a new hour starts a new row; the prune keeps 15 days.
- **API:** each procedure refuses non-admins, audits, and handles the refusals named above; `bulk` reports skipped ids.
- **In the real app:** with the `verify` skill, block a plugin and pause a server, and check both the admin and player screens.

New text goes in the English catalogs and every other locale, as `packages/i18n/test` requires. New error codes and end reasons need the docs build run locally, because CI isn't running.

## Delivery

Five pull requests into `refactor/monorepo`, each usable alone: plugin attribution with the problem history, then the Problems page, kill switch, fleet pause, then bulk actions. The history goes first because it only becomes useful once it has collected data.
