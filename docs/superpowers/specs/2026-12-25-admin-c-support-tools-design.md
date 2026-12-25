# Admin C: support tools

Status: draft for review. Depends on [A](2026-12-25-admin-a-incident-control-design.md) for blocks and pauses, and on [B](2026-12-25-admin-b-account-page-ban-review-design.md) for account links.

## Goal

The Overview says what needs doing today, the audit log can be searched and exported, and an admin can see what a player sees without their password and without being able to change anything.

Not included: a support role with fewer rights. It is worth adding when a second person helps run the service.

## 1. Needs attention

A card at the top of the Overview, from `attention.list`, refreshed with the page every 10 seconds. Each kind shows its count and up to 5 entries, with a link to the rest.

| Kind | Rule | Links to |
|---|---|---|
| Fleet pause or plugin block active | Any active | Control |
| Banned | Status `banned`, latest run ended within 7 days | Account page |
| Wrong password | Status `auth_failed`, latest run ended within 7 days | Account page |
| Gave up | Status `crash_loop`, latest run ended within 7 days | Account page |
| Proxy turned off by the runner | `enabled` is false and `disabled_reason` is set | Proxies |
| Plan ending | Cover ends within 7 days, only while billing is live | User page |

The 7-day limit keeps abandoned accounts off the list. Entries leave when their cause does, and there is nothing to dismiss. With nothing to show, the card says so in one line.

## 2. Audit filters and export

**Filters.** `audit.list` gains `action` (a prefix, so `admin.plugin.` matches every plugin action), `actor` (a username), `from` and `to`. They combine with AND, and with the existing `actorId` or `targetId` pair, which keeps its meaning. `audit.actions` returns the distinct actions for the picker. Filters are kept in the URL. Expanding a row shows its `meta`, which the page doesn't show today.

**Export.** `audit.export` takes the same filters and returns CSV text of the newest 10,000 matches, and whether there were more. The browser saves it as a file. A cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with `'`, so a spreadsheet doesn't run it as a formula. Each export is audited as `admin.audit.export` with its filters.

## 3. View as player

**What it does.** **View as player** on a user's page opens the player app in a new tab, showing that player's own screens for 30 minutes, with a fixed bar: "Viewing as alice, read-only" and an Exit button.

**Data.** New table `view_sessions`: `token_hash` (primary key), `view_id` (public uuid), `admin_id` and `user_id` (both cascade), `claimed_at`, `created_at`, `expires_at`. It is separate from `sessions`, so session counts, the sliding expiry and last sign-in are unaffected. It joins `SECRET_TABLES`, which Grafana can't read, and the hourly prune deletes expired rows.

**Starting.** The two apps may be on different domains, so the admin app can't set the player app's cookie.

1. `users.viewAs({ id })` creates a row with a one-time token, valid for 60 seconds, and returns `<client origin>/view#<token>`. The part after `#` is never sent to a server, so it stays out of access logs.
2. The player app's `/view` page removes the token from the address bar and sends it to `auth.startView`.
3. `startView` claims the row once, replaces its token with a new one, sets an `httpOnly` cookie `gge_view`, returns the row's public `view_id`, and fixes the expiry at 30 minutes from the claim. It never slides.
4. The tab keeps the `view_id` in `sessionStorage`, which belongs to that tab alone, and sends it as an `x-gge-view` header with every request. It then loads `/` afresh with `location.replace`. If `sessionStorage` can't be written, it stops with an error, because the tab would otherwise act as the admin.

Only an active user with the role `user` can be viewed. Admins and disabled users are refused with `VIEW_NOT_ALLOWED`. The admin's own player sign-in is a different cookie and still works after Exit.

**Who the request is.** The header decides, not the cookie, because every tab shares cookies.

- **With the header**, even an empty or malformed one, the request is a view. The cookie must match a live session with that `view_id`, and the user is the viewed player with `viewer: { username }` added. Anything else is refused with `VIEW_ENDED` (`UNAUTHORIZED`). It never falls back to the admin's own player account, where a click would be a real change.
- **Without the header**, the view cookie is ignored and the request is the admin's own player sign-in, if any.

So a view in one tab never changes another tab, and an old view cookie can't block signing in. Starting a second view replaces the cookie, which ends the first tab's view.

On `VIEW_ENDED` from any query, the player app clears the stored `view_id` and does a full page load of `/view/ended`, which says the view has ended and makes no signed-in calls. Exit calls `auth.endView`, which deletes the session, and does the same.

**Every change of identity is a full page load.** Clearing the cache isn't enough. Any part of the player's screen left mounted would send requests without the header, as the admin. The live-updates library also keeps its connection token when it reconnects, so a view would stay connected as the admin and stop polling. `LiveUpdates` isn't mounted on `/view` or `/view/ended`.

A link opened from a view in a new tab may open as the admin's own account, without the bar. That is expected. During a view the app doesn't save the player's language to the admin's browser.

Each request also checks that the admin is still active and still an admin. `revokeUserSessions` deletes view sessions where the user is either side, and signing out of the admin app deletes that admin's.

**Read-only is enforced on the server.** One middleware covers the whole client router. For a request with the header it allows only the procedures on this list and refuses everything else with `VIEW_READ_ONLY` (`FORBIDDEN`, which also makes live updates fall back to polling). `auth.startView` is called before the tab has a `view_id`, so it carries no header:

- `auth.me`, `auth.endView`
- `i18n.detect`, without saving the detected language
- `account.notificationPrefs`, `account.discordStatusChannel`, `account.discordEventAlerts`, `account.verifiedDiscordChannels`
- `notifications.list`, `alerts.list`
- `logs.feed`, `logs.facets`, `logs.activity`
- `accounts.list`, `accounts.runs`, `accounts.problems`
- `virtualPresets.list`
- `billing.config`, `billing.points`, `billing.myPurchases`, `billing.myPlan`
- `plugins.catalog`, `plugins.attackLimit`, `catalog.gameItems`, `store.names`, `servers.list`

Four reads are left out deliberately. `billing.myCodes` shows codes that can be redeemed. `account.exportData` is the player's whole record. `store.read` makes the player's running bot send requests to the game. `realtime.*` tokens outlive the view, so the player app polls instead, as it does when live updates are off.

A procedure added later is refused until someone lists it.

**In the player app.** Buttons that change something stay visible, so the admin sees the player's real screen. Pressing one shows the `VIEW_READ_ONLY` message.

**Audit.** `admin.user.view_as` is written at the claim, and `admin.user.view_as_end` on Exit. The player isn't notified, as decided on 2026-12-25. The player docs must say that an admin can view an account read-only.

## Tests

- **View sessions:** a token works once and not after 60 seconds; expiry doesn't slide; demoting or disabling the admin ends the view at once; an expired view returns `VIEW_ENDED` even with the admin's own player cookie present; with a view open in one tab, a request without the header acts as the admin's own account; an empty header is refused.
- **Read-only:** a test walks every procedure in the client contract and checks each one off the list is refused in a view session. This is the most important test in this group.
- **Attention:** one fixture per kind, plus an account banned 8 days ago that doesn't appear.
- **Audit:** filters combine; a formula cell is escaped; the 10,000 limit is reported.
- **In the real app:** view a player with the admin signed in to the player app in a second tab, check the view polls and shows the player's data, try to stop a bot, exit, and check the second tab was never affected.

## Delivery

Three pull requests: needs attention, audit filters and export, then view as player. The last changes sign-in, so it gets its own security review before merging.
