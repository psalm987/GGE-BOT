# Admin B: account page and ban review

Status: draft for review. Depends on [A](2026-12-25-admin-a-incident-control-design.md) for `problem_hours` and account restart.

## Goal

Everything about one game account is on one page with its own link, and each new ban keeps the evidence needed to work out what the bot was doing.

Done when:

- `/accounts/:id` shows status, settings, problems, runs, logs and bans.
- A ban made after this ships still shows its logs and settings months later.
- Admins can compare bans to see which plugins and proxies they share.

Not included: naming a cause automatically, editing a player's settings, and rebuilding evidence for earlier bans.

## 1. Account page

**Route.** `/accounts/:id`, linked from the Accounts table, the user page, Problems and Bans. An unknown id shows the same "no such" card as the user page.

**Header.** Account name, server, owner link, status, last error, proxy selector, and Restart and Stop buttons. Restart calls A's `accounts.bulk` with one id.

**Tabs**, with the open one in the URL:

| Tab | Content | Source |
|---|---|---|
| Overview | Status, last heartbeat, session, schedule, each plugin's last report | `accounts.get`, new |
| Settings | Enabled plugins and their options, read-only | `accounts.get` |
| Problems | The account's refusals | `accounts.problems`, new for admins, using the existing `accountProblems` |
| Runs and logs | What `AccountHistory` shows now | existing procedures |
| Bans | The account's bans | `bans.list` filtered by account |
| Audit | Entries about this account | existing `audit.list` with `targetId` |

`accounts.get` returns the `AdminAccount` that `accounts.list` returns, plus `plugins`, which the list leaves out for size. The password is never selected. Settings are shown as option names and stored values, with blocked plugins marked, and not through the player app's editors.

`AccountHistory` moves out of `UserAccounts.tsx` into its own component. The user page's accounts tab then links to the account page instead of opening the history below the table. Old links with `?tab=accounts&account=<id>` redirect to it.

## 2. Ban evidence

**What a ban looks like to the bot.** The game reports a ban only in its answer to a login. A bot banned while playing first loses its connection, then learns of the ban at the next login, which may be hours later after a schedule window. So the run marked `banned` is usually a short login attempt, and the run that matters is the one before it.

**Data.** New table `ban_reports`:

| Column | Meaning |
|---|---|
| `id` | |
| `account_id` | Cascade on delete, so deleting an account or user deletes its evidence |
| `run_id` | Unique and nullable, no foreign key, because runs are deleted after 90 days |
| `detected_at`, `banned_until` | When the login was refused, and the end the game gave, if any |
| `last_played_at` | When the last run that got past login ended; null if none is known. For a run that ended as `runner_lost`, whose end time is only when the runner came back, the time of its last log line |
| `snapshot` | jsonb, below |
| `note` | An admin's own text, up to 2,000 characters |

The snapshot holds a `version` number; the game's reason; the runner version; the humanize flags in force; the plugins and options the worker was running; the proxy's id, label and host hint, never its URL; the runs open at any time in the 24 hours before `last_played_at`, and those since; the `problem_hours` rows of the same period; and every retained log line with its `parts`, at most 500. `main.ts` passes the runner version, and the supervisor passes the humanize flags. The banned run is still open at this point, so it has no end time.

A run got past login when `bot_runs.logged_in_at`, a new column the runner sets on `Started`, is filled. Runs from before this ships have none, so the first bans after release may have no `last_played_at`. The snapshot then covers the 24 hours before `detected_at`, and the page shows the time last played and the attack count as unknown.

**Capture.** In the supervisor's `BotState` handler for `banned`, after `end()` has been called, a separate tracked write calls `store.recordBan`. It flushes pending logs, reads the rows above and inserts the report with `on conflict (run_id) do nothing`.

It is separate from `endAccount` on purpose: a failure to save evidence must never stop the account being marked banned. A failure is logged. If the runner dies in between, the ban has no report.

The options come from the worker's current `bot.spec.plugins`, not from the database, which the player may have edited since. They are those of the login that found the ban. If the player changed settings between the two, the audit log's `account.update` entries show it, and the page lists any since `last_played_at`.

**Retention.** Reports are deleted after 365 days by the hourly prune. A report with 500 log lines is about 100 KB, so a hundred bans take about 10 MB.

**Privacy.** The player's data export gains `banReports` with the dates, the reason, plugins and options, runs, refusals and log lines. It leaves out the proxy, the humanize flags, the runner version and the note, which are the operator's.

## 3. Bans page

**API.** `bans.list({ search?, serverId?, accountId?, plugin?, proxyId?, limit, offset })` returns every report, plus every `bot_runs` row with the end reason `banned` that has no report. The plugin and proxy filters match only bans that have one. `bans.get({ id })` returns one report, and `bans.setNote({ id, note })` is audited as `admin.ban.note`.

**List.** Time detected, time last played, account, owner, server, ban length, proxy, number of enabled plugins, and attacks logged in the hour before `last_played_at`.

Attack counts come from the log lines in the snapshot, counted with the same rule as `logActivity`. When the snapshot's lines don't reach back a full hour, the count is shown as "at least N".

**One ban.** The refusals before the ban, the plugins with their options, the runs, and the log ending at the ban. An older ban says "No evidence was kept for this ban".

**What they share.** Above the list, for the filtered bans that have reports: each plugin's and each proxy's share of bans, beside its share of all accounts wanted running now. The second figure matters: a plugin that 90% of accounts use will be in about 90% of bans. An account and its event twin share one login, so their reports within a day of each other count once. The panel is hidden below 5 reports, and says it shows overlap, not cause.

## When things fail

| Case | Result |
|---|---|
| The ban message arrives twice | The unique `run_id` keeps one report. |
| The run was never recorded (`run_id` null) | The report is still written. A repeat could add a second one, which is acceptable. |
| A snapshot has an older `version` | The page reads it field by field and leaves out what is missing. |

## Tests

- **Store:** a ban with no known last play still saves its runs, refusals and logs; a ban found hours after the last play counts attacks back from the last play; `recordBan` includes lines still waiting to be flushed, never contains a proxy URL or password, and writes once per run.
- **Supervisor:** a failing `recordBan` still ends the account as banned and notifies its owner.
- **API:** a ban without a report is listed; a report whose run was pruned is listed once; the shares are right against a known fixture; the export holds none of the operator's fields.
- **In the real app:** open an account from each place that links to it, and check old user-page links redirect.

## Delivery

Two pull requests: ban capture first, because evidence is lost until it runs, together with its data export; then the account page and the Bans page.
