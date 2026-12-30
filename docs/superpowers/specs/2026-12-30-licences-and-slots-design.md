# Licences and account slots

Status: approved by the owner on 30 December 2026, with the website release added at their request.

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
- Bulk discounts, moving a used licence, and using several licences in one step.

## Website release, first

The owner wants two things live before payments work, so they ship on their own, ahead of everything else here:

- Every sign-up button on the home page says "Try free for 7 days". No card is asked for.
- The home page has a pricing section: US$8.49 for 28 days, per game account, with the total for several accounts. The menu links to it.

The page must stay true until licences are on sale, so the pricing section and the cost question both say that licences aren't on sale yet and one bot runs free until they are. A player who signs up now still gets the 7 days at go-live.

The legal text below ships with this release, because the published terms say "a month" and would contradict the page.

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
   - **The bot has signed in to this game login for this player before:** the time starts now. The `game_sign_ins` table records this (see Data), not `bot_runs`, which follows an account through a rename.
   - **Otherwise:** the licence waits. Its time starts at the first successful sign-in.
3. A game login can hold one waiting licence per player. A second is refused until the bot has signed in.

While a licence waits, the account may run, so that it can sign in. A mistyped name costs nothing:

- **Correcting the server or name** takes the licence back to unused and uses it again on the new login, by the rules above. It then waits, queues or starts there. If the new login already has a waiting licence, or fails the trial check, the licence stays unused and the app says so.
- **Removing the account** takes the licence back to unused.
- **If the player's event twin or main still has the old login,** the licence stays with that one, and the corrected or removed account no longer has it.

A licence that came from someone else's code goes back to the player who entered the code, not to the buyer, and the code stays spent.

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
- `trial_game_accounts` still allows one trial per game login. It is claimed when the trial is used. A trial that goes back to unused gives up its claim, so a typo doesn't use up a stranger's trial.

### Go-live

In the transaction that turns billing on. It does nothing if billing is already live, and works out which accounts each player may run before it sets the switch:

1. Each active, verified player who has had no trial gets a trial licence.
2. For every active player, go through the accounts they may run at that moment, oldest first. Skip an account that already has time or a waiting licence.
3. The first account whose game login no other trial has claimed uses the player's trial, if they have an unused one.
4. Every other account gets 7 days from the "admin" source.

A licence that waited while billing was off starts now if the bot has signed in to its game login since.

So nobody's bot stops that day, whether they have more than one bot, have a game login another trial claimed, or go through a second go-live after billing was turned off. This replaces `max_bots_override`. Time starts at go-live or waits, by the usual rules.

### Refunds and corrections

- Refunding a purchase cancels its licences that are unused, waiting or queued, and takes back its points. A licence whose time has started keeps it.
- An admin can cancel one licence in any of those three states, or end one that is running.
- When a running or queued licence goes, the licences queued behind it move earlier, so no gap is left.
- Ending a licence at the instant it starts cancels it, so no licence has zero length.
- None of these change `desired_state`. The runner stops an account with no time left, as when time ends by itself.

## Data

A new table, `licences`, holds one row per licence for its whole life. It replaces `license_codes` and `plan_periods`.

| Column | Meaning |
|---|---|
| `id`, `created_at` | |
| `holder_id` | Who has it: the buyer or the player given it, then whoever enters its code. Set null when they are deleted. |
| `source` | `purchase`, `points`, `trial` or `admin` |
| `purchase_id` | Set for `purchase`. The buyer sees the licences of their purchases through it. |
| `days` | Length, copied when the licence is made |
| `code` | `GGE-XXXX-XXXX-XXXX`; null when it can't be given away |
| `code_used_at` | When someone entered the code. Never cleared, so a code works once, even if the licence goes back to unused. |
| `used_by`, `used_at` | Who used it and when |
| `account_hash` | The game login: `trialAccountHash`, renamed `gameLoginHash` |
| `starts_at`, `ends_at` | Both null until time starts, then both set |
| `revoked_at` | When it was cancelled |
| `granted_by`, `note` | For an admin gift |
| `reminded_7_at`, `reminded_1_at`, `ended_notice_at` | Which notices about its end have gone out |

The state is worked out from these columns and never stored:

| State | Condition |
|---|---|
| Cancelled | `revoked_at` is set |
| Unused | `used_at` is null |
| Waiting | used, and `starts_at` is null |
| Queued | `starts_at` is later than now |
| Running | now is between `starts_at` and `ends_at` |
| Ended | `ends_at` has passed |

The database enforces: `starts_at` and `ends_at` are set together and in order; a licence with a start has been used (`used_at` is set, though `used_by` may be empty); one trial per holder; and one waiting licence per `used_by` and `account_hash`, not counting cancelled ones.

When a player deletes their login, a `BEFORE DELETE` trigger on `users` clears `account_hash` on the licences they used and cancels those still waiting. A foreign key can only clear `used_by`. Codes they bought and gave away keep working.

Other changes:

- A new table, `game_sign_ins` (`user_id`, `account_hash`, `first_at`), records that the bot has signed in to a game login for a player. The runner writes it, also while billing is off, when no licence starts. It is deleted with the player. The migration fills it from `bot_runs.logged_in_at`.
- `points_ledger` gains `licence_id`, which replaces `period_id`. A repeated redemption finds its first answer through it.
- `app_settings` gains `licence_price_minor`, `licence_currency` and `licence_points`. A null price means licences aren't sold online, as with packages today. `LICENCE_DAYS = 28` is a constant in `@gge/contracts`.
- `purchases.seats` keeps its meaning, the number bought. `package_id` becomes nullable and new purchases leave it empty.
- A purchase earns quantity × `licence_points`. That starts at 1, and a licence costs 8 points, as today.
- `licences` gets a notify trigger like the one on `plan_periods`, so the runner reacts at once.

### Migration

Two pull requests, because migrations run while the old containers still serve.

1. **Add and convert.** Create the new tables and columns, and leave the old ones in place.
   - Cover left in `plan_periods` becomes one unused `admin` licence per player, with the days rounded up and a note.
   - A trial that is over or converted is kept as an ended trial licence with no game login, so nobody gets a second one.
   - An unredeemed code becomes an unused purchase licence with the same code. A redeemed or cancelled one becomes a cancelled licence, because any time left is already converted.
   - `schema.ts` drops the old tables and columns now, though the database keeps them. Drizzle names every column in `schema.ts` when it inserts, so leaving them in would break sign-up and checkout while the second pull request deploys. Take the generated `DROP` statements out of this migration by hand.
   - `purchases.package_id` loses `NOT NULL`.
2. **Drop, once the first is live,** in hand-written SQL: `points_ledger.period_id`, `plan_periods`, `license_codes`, `purchases.package_id`, `packages`, `users.max_bots_override` with its part of the notify trigger, `app_settings.points_redeem_plan` and `points_redeem_days`, then `plans`.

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
| `apps/runner/src/store.ts` | On sign-in, writes `bot_runs.logged_in_at` and `game_sign_ins` and starts a waiting licence, in one transaction. It uses the server and name the bot signed in with, not the account's current ones. A failed write is tried again at each heartbeat, and when the run closes. |
| `apps/runner/src/plan.ts`, `specs.ts`, `proxies.ts` | Use the new entitlement, and wake at the next start or end |

Locks are always taken in one order: the purchase, then the players in id order, then the licences. A refund locks the buyer and the players who used its licences together, then reads the licences again. Two people entering one code take turns on the licence row, and the second gets `CODE_USED`.

### API

| Route | Change |
|---|---|
| `billing.config` | Returns price, currency, days, points per licence and points cost. No packages. |
| `billing.checkout` | Takes `quantity`, 1 to 50. The amount is quantity × price, saved on the purchase. |
| `billing.licences` | New. Licences the caller holds, used or bought. Replaces `myCodes` and `myPlan`. One they bought and gave away shows who used it, with no Use or Copy code. |
| `billing.useLicence` | New. Takes `licenceId` and `accountId`. Only the holder may use a licence. |
| `billing.redeemCode` | Also takes `accountId` |
| `billing.redeemPoints` | Gives an unused licence |
| `accounts.*` | Each account gains `licence`: `waiting`, or its end and whether it is a trial; null without one |
| `billing.myPurchases` | Quantity in place of the package |

Admin routes:

| Today | Becomes |
|---|---|
| `billing.packages`, `updatePackage`, `plans`, `updatePlan` | Removed. Price, currency and points move into `billing.settings` and `updateSettings`. |
| `billing.recordPurchase` | Takes `quantity` in place of `packageId` |
| `billing.grantDays` | `giveLicences`: a player, a count, days and a note |
| `billing.revokeCode` | `cancelLicence` |
| `billing.endPeriod` | `endLicence` |
| `billing.userPlan` | `userLicences` |
| `users.setLimitOverride` | Removed |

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
- **Use examples** next to the total, as CitadelOps does: "3 licences: three accounts for 28 days, or one account for 84 days."
- **After paying:** the return page offers to use the new licences on accounts with no time.
- **Account cards:** the time left, "Starts at first sign-in", or "No licence" with a button to use or buy one.

**Admin app.** The Billing page sets the price and points in place of packages and plans. The user page lists licences with give, cancel and end. The user filter keeps trial, ending within 7 days, and none.

**Banners.** Except for the over-limit one, they show only while billing is live:

| Today | Becomes |
|---|---|
| Plan ending within 14 days | Accounts whose time ends within 3 days, with nothing queued |
| No plan | None of the player's accounts has time or a waiting licence |
| Over the limit | Stays while billing is off, as today. While live there is none: each account card says whether it has a licence. |
| Enough points to redeem | Stays, without the plan name |

**Notifications.** A reminder goes out 7 days and 1 day before an account's time ends, and a notice once it has ended. An account with more time queued gets none. A reminder is skipped if the account's unbroken time was never longer than that many days, as today, so 7-day trials and go-live gifts aren't reminded on day one.

Each sweep puts all of a player's due accounts into one message that names them, and marks each licence as told. Reminders also take in accounts due within the next hour, because licences bought together usually start minutes apart. "Has ended" names only accounts whose unbroken time ended in the last 7 days, as today. A game login the player no longer has an account for gets no message.

| Kind | Change |
|---|---|
| `trial_started` | Sent when the trial's time starts, because it has no end before that |
| `plan_expiring`, `plan_expired` | Carry a list of accounts with their ends |
| `purchase_completed` | Carries the quantity. Messages already stored with a package still show. |

**Also updated:** the data export, the Grafana players dashboard, the docs page on plans, and all 28 languages.

## Legal text

The terms, refund policy and privacy policy change in the website release, with a new version, so existing players are asked to accept them once. The new text includes renewal as project 2 will build it, to avoid asking twice.

- A licence costs US$8.49 and runs one game account for 28 days. The price is per 28 days, which is 13 payments a year for an account that renews all year.
- Time starts at the first successful sign-in and can't be paused or moved.
- Renewal is off until the player switches it on for a game account.
- A refund covers unused licences, and those whose time hasn't started, within 14 days. If a game account is banned, the running 28 days aren't refunded and licences queued behind them are.
- Privacy: we keep a scrambled form of the game logins the bot has signed in to and that licences were used on until the player deletes their NeiseBot account.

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
  - Correcting a name while waiting, to a login that is new, has time, has signed in before, or already has a waiting licence. It is refused once time has started.
  - Removing a waiting account gives the licence back, and an event twin keeps it.
  - A code that was entered and came back unused can't be entered by anyone else.
  - Removing and adding back an account keeps its time.
  - Go-live leaves every bot that was allowed to run still running, including with `max_bots` above 1, a login another trial claimed, a waiting licence, and a second go-live.
  - Deleting a player clears the game login from their licences.
- **Runner:** the first sign-in starts the time once, a failed sign-in doesn't, a failed write is retried, a rename during sign-in credits the right login, and one account ending leaves the others running.
- **Migration:** a database with cover, redeemed codes and unredeemed codes.
- **Billing off:** the existing tests for free players pass unchanged.
- **In the real app:** with a Paystack test key, buy three, use one, give one to a second user, and check both apps at phone width.
