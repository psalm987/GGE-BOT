# Licences and account slots

Status: draft for the owner's review, 30 December 2026.

## Goal

A player can run several game accounts from one login by buying one licence for each. One licence runs one game account for **28 days** and costs US$8.49.

Done when, with billing live:

- A player can buy 1 to 50 licences in one payment. Ten cost US$84.90.
- A player can use a licence on a game account of their own, or give its code to someone else.
- Each game account runs until its own time ends, and stops alone.
- The free trial is 7 days on one game account, counted from the first time the bot signs in.
- The Basic and Team plans are gone from the apps, docs and legal text.

While billing is off, players notice nothing: `users.max_bots` stays the limit, and no plan, trial, licence or point is shown.

### Decisions the owner made

| Decision | Choice |
|---|---|
| What a used licence can do | It stays on its game account. It can't be moved. |
| Who can use a licence | The buyer, or anyone they give the code to |
| Length | 28 days. Never "a month" in code, copy or legal text. |
| Price | Flat US$8.49 each, with no bulk discount |
| Renewal (project 2) | Only the accounts a player switches on, in one payment. People given a licence pay for their own. |

The 28-day decision replaces the line in the [landing page spec](2026-12-30-neisebot-landing-and-legal-design.md) that says renewal moves plans to calendar months.

### Not included

- **Automatic renewal.** Project 2. This design gives it an end date per game account to renew.
- **Credits and referrals.** Project 3. Points keep today's rules, except that they now buy a licence.
- **The "Try free for 7 days" button.** It goes live when billing does, because the bot is free without a time limit until then.
- Bulk discounts, moving a used licence, and using several licences in one step.

## Rules

### Getting a licence

| Source | Days | Has a code to give away |
|---|---|---|
| Purchase | 28 | Yes |
| Points | 28 | No. The terms say points can't be transferred. |
| Trial | `app_settings.trial_days`, 7 today | No |
| Admin gift | 1 to 366, chosen by the admin | No |

An unused licence doesn't expire.

### Using a licence

1. The player picks an unused licence and one of their game accounts, and confirms a message that says it can't be moved later and that a ban doesn't refund it. Entering a code works the same way: the player picks the account in the same step.
2. The time starts as follows:
   - **The account has time left:** the licence queues, and starts when that time ends.
   - **The bot has signed in to this game account for this player before:** the time starts now.
   - **Otherwise:** the licence waits. Its time starts at the first successful sign-in.
3. An account can hold one waiting licence. A second is refused until the bot has signed in.

While a licence waits, the account may run, so that it can sign in. The player can still correct the server or name, and the licence follows. This is how a mistyped name costs nothing.

### Which game account a licence covers

A licence covers one player's use of one game login: a server and a name, ignoring case. This has three effects:

- A main account and its event twin share one licence, as they share one place today.
- Removing a game account and adding it back keeps its time.
- Changing the server or name of an account whose time has started would lose or move the licence, so the API refuses it until the time ends. For a real mistake, an admin ends the licence and gives a new one with the days left.

If another player adds the same game login, they need their own licence.

### Running

- With billing live, an account may run when a licence covers it now or waits on it. Admins run everything.
- At the end of its time the runner stops that account only. `desired_state` stays `running`, so the bot starts again when time is added. This is today's behaviour, per account.
- With billing live, a login can hold up to 50 game accounts, licensed or not. Event twins with a main don't count.

### Trial

- A player gets one trial licence when they confirm their email, or at go-live. It is used like any other licence. The Start button offers it on an account with no time.
- `trial_game_accounts` still allows one trial per game login. It is checked when the trial is used, and again if the account is corrected while the licence waits.

### Go-live

Each active, verified player who has had no trial gets one, in the transaction that turns billing on. It is used at once on the oldest account they may run. Every other account they may run at that moment gets 7 days from the "admin" source, so nobody's bot stops that day. This replaces `max_bots_override`.

For an account the bot has signed in to before, time starts at go-live. Otherwise the licence waits.

### Refunds and corrections

- Refunding a purchase cancels its licences that are unused, waiting or queued, and takes back its points. A licence whose time has started keeps it.
- An admin can cancel one licence in any of those three states, or end one that is running.
- When a running or queued licence goes, the licences queued behind it move earlier, so no gap is left.

## Data

`license_codes` becomes `licences`, and one row holds a licence for its whole life. This replaces `plan_periods`.

| Column | Meaning |
|---|---|
| `id`, `created_at` | |
| `holder_id` | Who got it: the buyer, or the player given it. Set null when they are deleted. |
| `source` | `purchase`, `points`, `trial` or `admin` |
| `purchase_id` | Set for `purchase` |
| `days` | Length, copied when the licence is made |
| `code` | `GGE-XXXX-XXXX-XXXX`; null when it can't be given away |
| `used_by`, `used_at` | Who used it and when |
| `account_hash` | The game login: `trialAccountHash`, renamed `gameLoginHash` |
| `starts_at`, `ends_at` | Both null until time starts, then both set |
| `revoked_at` | When it was cancelled |
| `granted_by`, `note` | For an admin gift |

The state is worked out from these columns and never stored:

| State | Condition |
|---|---|
| Cancelled | `revoked_at` is set |
| Unused | `used_at` is null |
| Waiting | used, and `starts_at` is null |
| Queued | `starts_at` is later than now |
| Running | now is between `starts_at` and `ends_at` |
| Ended | `ends_at` has passed |

The database enforces: `starts_at` and `ends_at` are set together and in order; a licence with a start has been used; one trial per holder; and one waiting licence per `used_by` and `account_hash`.

When a player deletes their login, licences they used lose `used_by` and `account_hash`. Codes they bought and gave away keep working.

Other changes:

- `app_settings` gains `licence_price_minor`, `licence_currency` and `licence_points`. A null price means licences aren't sold online, as with packages today. `LICENCE_DAYS = 28` is a constant in `@gge/contracts`.
- `purchases.seats` keeps its meaning, the number bought. `package_id` becomes nullable and new purchases leave it empty.
- The notify trigger on `plan_periods` moves to `licences`, so the runner reacts at once.

### Migration

Two pull requests, because the old runner reads `max_bots_override` for a short time while a new version deploys.

1. Add the new columns and convert what exists. Cover left in `plan_periods` becomes one unused `admin` licence per player, with the days rounded up and a note. An unredeemed code becomes an unused purchase licence. A redeemed code is marked cancelled, because its time is in the converted cover.
2. After the first is live: drop `plans`, `packages`, `plan_periods`, `purchases.package_id`, `users.max_bots_override`, `app_settings.points_redeem_plan` and `app_settings.points_redeem_days`.

Billing has never been live, so few or no rows are expected. The plan's first step counts them in production, read-only.

## Units

| Unit | Does |
|---|---|
| `packages/contracts/src/licences.ts` | The state function, queue order and end of cover. No database. Replaces `plans.ts`. |
| `packages/contracts/src/entitlement.ts` | Which accounts may run: by `max_bots` with billing off, by a given set of covered ids with billing live |
| `packages/db/src/licences.ts` | Loads cover for a set of accounts, and starts a waiting licence. Shared by the API and the runner. |
| `apps/api/src/services/licences.ts` | Mint, use, use by code, cancel, end, and the go-live grants. Replaces `plans.ts` and `codes.ts`. |
| `apps/api/src/services/purchases.ts` | Delivers a paid purchase by minting licences |
| `apps/api/src/services/licence-expiry.ts` | Reminders. Replaces `plan-expiry.ts`. |
| `apps/runner/src/store.ts` | Starts a waiting licence in the transaction that first records `bot_runs.logged_in_at` |
| `apps/runner/src/plan.ts`, `specs.ts`, `proxies.ts` | Use the new entitlement, and wake at the next start or end |

Every change to a player's licences first locks their row in `users`, then the licence row. Two people entering one code take turns, and the second gets `CODE_USED`.

### API

| Route | Change |
|---|---|
| `billing.config` | Returns price, currency, days, points per licence and points cost. No packages. |
| `billing.checkout` | Takes `quantity`, 1 to 50. The amount is quantity × price, saved on the purchase. |
| `billing.licences` | New. Licences the caller holds or used. Replaces `myCodes` and `myPlan`. |
| `billing.useLicence` | New. Takes `licenceId` and `accountId`. |
| `billing.redeemCode` | Also takes `accountId` |
| `billing.redeemPoints` | Gives an unused licence |
| `accounts.*` | Each account gains `licence`: `waiting`, or its end and whether it is a trial; null without one |
| `admin.billing` | `giveLicences`, `cancelLicence` and `endLicence` replace `grantDays`, `revokeCode`, `endPeriod`, `plans`, `updatePlan` and `setLimitOverride` |

A buyer sees who used a code they gave away, as today, but not on which game account.

### Errors

| Code | When | What the player can do |
|---|---|---|
| `NO_LICENCE` | Starting an account with no time | Use a licence or buy one |
| `LICENCE_WAITING` | Using a second licence before the first sign-in | Start the bot first |
| `LICENCE_USED`, `LICENCE_CANCELLED` | The licence was used or cancelled in another tab | Pick another |
| `ACCOUNT_LICENSED` | Changing the server or name while time is left | Contact support |
| `ACCOUNT_LIMIT` | Adding a 51st account | Remove one |

These replace `NO_PLAN` and `PLAN_LIMIT`, except that `PLAN_LIMIT` stays while billing is off. `CODE_INVALID`, `CODE_USED`, `CODE_REVOKED` and `TRIAL_GAME_ACCOUNT_USED` stay. If a payment succeeds but delivery fails, the webhook and the return page retry it, as today.

## Screens

**Player app.** The Plan page becomes Licences, still at `/plan`, because Paystack returns there.

- **Buy:** a quantity box, the total, and "Each licence runs one game account for 28 days."
- **My licences:** grouped as unused, on an account, and ended or cancelled. An unused one has Use and, if it has a code, Copy code.
- **Enter a code:** the code and the game account.
- **Points:** as today, giving a licence.
- **After paying:** the return page offers to use the new licences on accounts with no time.
- **Account cards:** the time left, "Starts at first sign-in", or "No licence" with a button to use or buy one.

**Admin app.** The Billing page sets the price and points in place of packages and plans. The user page lists licences with give, cancel and end. The user filter keeps trial, ending within 7 days, and none.

**Notifications.** Reminders go out 7 days and 1 day before an account's time ends, and once when it has ended. Accounts whose time ends on the same UTC date share one message that names them, so ten accounts don't send ten emails. An account with more time queued gets no reminder. The three existing kinds and their on/off settings stay. A trial gets no 7-day reminder.

**Also updated:** the data export, the Grafana players dashboard, the docs page on plans, and all 28 languages.

## Legal text

The terms, refund policy and privacy policy change in the same pull request, with a new version, so existing players are asked to accept them once. The new text includes renewal as project 2 will build it, to avoid asking twice.

- A licence costs US$8.49 and runs one game account for 28 days. The price is per 28 days, which is 13 payments a year for an account that renews all year.
- Time starts at the first successful sign-in and can't be paused or moved.
- Renewal is off until the player switches it on for a game account.
- A refund covers unused licences, and those whose time hasn't started, within 14 days. If a game account is banned, the running 28 days aren't refunded and licences queued behind them are.
- Privacy: we keep a scrambled form of the game login a licence was used on until the player deletes their NeiseBot account.

The owner's lawyer should read this together with the text already waiting for review.

## Before licences go on sale

These don't block building, because everything stays hidden until billing is live.

- **Server capacity.** Each bot is a thread that may use up to 512 MB of heap. Measure real memory and CPU per bot in production, and work out how many bots the server can hold. If the answer is below likely demand, get a bigger server first. Setting the price to empty stops sales at any time.
- **Proxies.** Without a free proxy place, extra accounts connect from the server's own address, which can link them in the publisher's eyes. Check that the pool has enough places.
- **Auto-renewal** has to be finished, as already decided.

## Tests

- **Contracts:** each state at its exact boundary, queue order, and entitlement with billing on and off, with twins and admins.
- **API, on a real Postgres:**
  - Ten bought licences on ten accounts run all ten. This is what Team codes can't do today.
  - Two users entering one code at once: one gets it.
  - A webhook and a confirm arriving together mint once.
  - A refund with one licence each running, queued, waiting and unused.
  - Correcting a name while waiting works, and is refused once time has started.
  - Removing and adding back an account keeps its time.
  - Go-live leaves every bot that was allowed to run still running, including for a player with `max_bots` above 1.
- **Runner:** the first sign-in starts the time once, a failed sign-in doesn't, and one account ending leaves the others running.
- **Migration:** a database with cover, redeemed codes and unredeemed codes.
- **Billing off:** the existing tests for free players pass unchanged.
- **In the real app:** with a Paystack test key, buy three, use one, give one to a second user, and check both apps at phone width.
